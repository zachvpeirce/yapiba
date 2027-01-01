package app.yapiba

import android.app.Activity
import android.Manifest
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.SystemClock
import android.view.View
import android.view.WindowInsets
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import org.json.JSONObject

/** Yapiba in a web view, signed in as in a browser. */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private lateinit var failed: View
    private var origin: String? = null
    private var picking: ValueCallback<Array<Uri>>? = null

    /** The page's wait for the microphone, while Android asks you. */
    private var listening: PermissionRequest? = null
    private var synced = false
    private var back: OnBackInvokedCallback? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this)
        failed = failedView()
        val root = FrameLayout(this)
        root.addView(web)
        root.addView(failed)
        keepClearOfSystemBars(root)
        setContentView(root)
        setUpWeb()

        origin = Store(this).origin
        val origin = origin ?: run {
            // Saving an address there opens a new one of these.
            startActivity(Intent(this, SettingsActivity::class.java))
            finish()
            return
        }
        // Distributors expect to hear from us now and then, or an endpoint can go stale.
        if (Store(this).endpoint != null) runCatching { Push.again(this) }
        if (keepsStopping) {
            // Loading it again by itself would only stop it again, for ever.
            keepsStopping = false
            showFailed(R.string.page_stopped)
        } else if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) {
            web.loadUrl(pathFrom(intent, origin) ?: "$origin/")
        }
    }

    override fun onResume() {
        super.onResume()
        web.onResume()
        val now = Store(this).origin ?: return
        if (now != origin) {
            origin = now
            web.clearHistory()
            web.loadUrl("$now/")
        }
    }

    override fun onPause() {
        CookieManager.getInstance().flush()
        web.onPause()
        super.onPause()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val origin = Store(this).origin ?: return
        pathFrom(intent, origin)?.let(web::loadUrl)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onDestroy() {
        web.destroy()
        super.onDestroy()
    }

    /** Any app can start this one, so the path is only ever taken as one on our own server. */
    private fun pathFrom(intent: Intent, origin: String): String? =
        Address.resolve(origin, intent.getStringExtra(Notifications.EXTRA_PATH))

    private fun setUpWeb() {
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            userAgentString = "$userAgentString YapibaAndroid/${BuildConfig.VERSION_NAME}"
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (!request.isForMainFrame) return false
                val home = origin ?: return true
                val next = request.url.toString()
                return when (Navigation.decide(home, view.url, next, request.isRedirect)) {
                    Navigation.Where.HERE -> false
                    Navigation.Where.BROWSER -> true.also { openOutside(request.url) }
                    Navigation.Where.NOWHERE -> true
                }
            }

            override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
                failed.visibility = View.GONE
            }

            override fun onPageFinished(view: WebView, url: String) {
                CookieManager.getInstance().flush()
                keepRegistered(url)
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
                // Sign-in ends with a change of page inside the app, which finishes no load.
                keepRegistered(url)
                watchBack()
            }

            // Android may stop the page's process to free memory; without this the app goes with it.
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                val now = SystemClock.elapsedRealtime()
                keepsStopping = now - stoppedAt < 60_000
                stoppedAt = now
                recreate()
                return true
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError,
            ) {
                if (request.isForMainFrame) showFailed(R.string.cannot_reach)
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            // Only the microphone, and only for our own server.
            override fun onPermissionRequest(request: PermissionRequest) {
                val home = origin
                if (home == null || !Address.sameOrigin(request.origin.toString(), home) ||
                    PermissionRequest.RESOURCE_AUDIO_CAPTURE !in request.resources
                ) {
                    return request.deny()
                }
                val had = checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                if (had == PackageManager.PERMISSION_GRANTED) {
                    return request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                }
                listening?.deny()
                listening = request
                requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), ASK_MICROPHONE)
            }

            override fun onShowFileChooser(
                view: WebView,
                callback: ValueCallback<Array<Uri>>,
                params: FileChooserParams,
            ): Boolean {
                picking?.onReceiveValue(null)
                picking = callback
                return try {
                    startActivityForResult(params.createIntent(), PICK_FILE)
                    true
                } catch (e: ActivityNotFoundException) {
                    picking = null
                    false
                }
            }
        }
        web.setDownloadListener { url, _, disposition, type, _ -> download(url, disposition, type) }
    }

    /** Once per launch, and again after signing in: the two sides may have come to differ. */
    private fun keepRegistered(url: String) {
        val home = origin ?: return
        if (!Address.sameOrigin(url, home)) return
        if (url.removePrefix(home).startsWith("/login")) {
            synced = false
            Store(this).forgetRegistration()
            return
        }
        if (synced) return tellSettings()
        synced = true
        Push.finish(applicationContext)
        Server.sync(this) { outcome ->
            runOnUiThread {
                when (outcome) {
                    Server.Outcome.ON -> {
                        tellSettings()
                        learnServerKey()
                    }
                    Server.Outcome.REMOVED -> Push.turnOff(this)
                    Server.Outcome.LATER -> synced = false
                }
            }
        }
    }

    /**
     * Turning notifications on before signing in registers without the server's key, which some
     * distributors need. Once it can be asked for, register again with it.
     */
    private fun learnServerKey() {
        val store = Store(this)
        if (store.serverKey != null) return
        Server.fetchKey(this) {
            runOnUiThread { if (store.serverKey != null) runCatching { Push.again(this) } }
        }
    }

    /** Yapiba's notification settings show "This device" from what is stored under this name. */
    private fun tellSettings() {
        val id = Store(this).takeIf { it.registered }?.deviceId ?: return
        val home = origin ?: return
        // Never into another site's storage, such as a sign-in provider's.
        if (!Address.sameOrigin(web.url ?: return, home)) return
        // Only where nothing is: a "turn off" there empties it, and is read back at the next sync.
        web.evaluateJavascript(
            "if (!localStorage.getItem('yap:push:id')) localStorage.setItem('yap:push:id', ${JSONObject.quote(id)})",
            null,
        )
    }

    private fun openOutside(uri: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (e: ActivityNotFoundException) {
            // Nothing on the phone opens this kind of link.
        }
    }

    /** A file from our own server, saved to Downloads. */
    private fun download(url: String, disposition: String?, type: String?) {
        val home = origin ?: return
        if (!Address.sameOrigin(url, home)) return
        val name = URLUtil.guessFileName(url, disposition, type)
        val request = DownloadManager.Request(Uri.parse(url))
            .setMimeType(type)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
        CookieManager.getInstance().getCookie(url)?.let { request.addRequestHeader("Cookie", it) }
        getSystemService(DownloadManager::class.java).enqueue(request)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != ASK_MICROPHONE) return
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
            listening?.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
        } else {
            listening?.deny()
        }
        listening = null
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != PICK_FILE) return
        picking?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data))
        picking = null
    }

    /** Back goes back a page while there is one, and otherwise leaves the app as usual. */
    private fun watchBack() {
        if (Build.VERSION.SDK_INT < 33) return
        val current = back
        if (web.canGoBack() && current == null) {
            val callback = OnBackInvokedCallback { web.goBack() }
            back = callback
            onBackInvokedDispatcher.registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                callback,
            )
        } else if (!web.canGoBack() && current != null) {
            onBackInvokedDispatcher.unregisterOnBackInvokedCallback(current)
            back = null
        }
    }

    @Deprecated("Android 12 and older")
    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        if (web.canGoBack()) web.goBack() else super.onBackPressed()
    }

    private fun showFailed(why: Int) {
        failed.findViewById<TextView>(android.R.id.message).setText(why)
        failed.visibility = View.VISIBLE
    }

    private fun failedView(): View = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        gravity = android.view.Gravity.CENTER
        visibility = View.GONE
        val pad = (24 * resources.displayMetrics.density).toInt()
        setPadding(pad, pad, pad, pad)
        val solid = android.util.TypedValue()
        context.theme.resolveAttribute(android.R.attr.colorBackground, solid, true)
        setBackgroundColor(solid.data)
        addView(TextView(context).apply { id = android.R.id.message })
        addView(Button(context).apply {
            setText(R.string.retry)
            setOnClickListener {
                // After the page stopped, a new web view has nothing to reload.
                if (web.url == null) web.loadUrl("$origin/") else web.reload()
            }
        })
        addView(Button(context).apply {
            setText(R.string.settings)
            setOnClickListener { startActivity(Intent(context, SettingsActivity::class.java)) }
        })
    }

    private companion object {
        const val PICK_FILE = 2
        const val ASK_MICROPHONE = 3

        // Kept while the screen is made again, so here and not on it.
        var stoppedAt = -60_000L
        var keepsStopping = false
    }
}

/** Android 15 draws apps under the system bars and keyboard unless they make room. */
fun keepClearOfSystemBars(view: View) {
    view.setOnApplyWindowInsetsListener { v, insets ->
        if (Build.VERSION.SDK_INT >= 30) {
            val bars = insets.getInsets(
                WindowInsets.Type.systemBars() or
                    WindowInsets.Type.displayCutout() or
                    WindowInsets.Type.ime(),
            )
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsets.CONSUMED
        } else {
            v.fitsSystemWindows = true
            insets
        }
    }
}
