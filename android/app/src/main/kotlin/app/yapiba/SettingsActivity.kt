package app.yapiba

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.text.InputType
import android.view.View
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.unifiedpush.android.connector.UnifiedPush

/** The address, notifications, and the way to the bridge sign-ins. */
class SettingsActivity : Activity() {
    private lateinit var status: TextView
    private lateinit var delivery: Button

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val store = Store(this)
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = (20 * resources.displayMetrics.density).toInt()
            setPadding(pad, pad, pad, pad)
        }
        val address = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setHint(R.string.address_hint)
            setText(store.origin)
        }
        status = TextView(this)
        column.addView(TextView(this).apply { setText(R.string.address_prompt) })
        column.addView(address)
        column.addView(button(R.string.save) { save(address.text.toString()) })
        column.addView(button(R.string.notifications) {
            if (Store(this).origin != null) Push.turnOn(this) { status.text = it }
        })
        column.addView(status)
        delivery = button(R.string.push_change) { Push.change(this) { status.text = it } }
        column.addView(delivery)
        // MATRIX's own page; the sign-in happens there, between the server and the bridge.
        column.addView(button(R.string.bridges) { open("/settings/channels/matrix") })

        val scroll = ScrollView(this)
        scroll.addView(column)
        keepClearOfSystemBars(scroll)
        setContentView(scroll)
    }

    // Registration finishes after the button is pressed, so the line under it follows along.
    private var stopWatching: (() -> Unit)? = null

    override fun onStart() {
        super.onStart()
        showStatus()
        stopWatching = Store(this).watch { runOnUiThread { showStatus() } }
    }

    override fun onStop() {
        stopWatching?.invoke()
        super.onStop()
    }

    private fun showStatus() {
        val store = Store(this)
        showDelivery()
        status.setText(
            when {
                store.registered -> R.string.push_on
                store.endpoint != null -> R.string.push_unfinished
                else -> R.string.push_off
            },
        )
    }

    /** Which way notifications come, and a way to change it, where there is more than one. */
    private fun showDelivery() {
        val saved = UnifiedPush.getSavedDistributor(this)
        val choice = saved != null && UnifiedPush.getDistributors(this).size > 1
        delivery.visibility = if (choice) View.VISIBLE else View.GONE
        if (choice) delivery.text = getString(R.string.push_change, Push.name(this, saved!!))
    }

    private fun button(label: Int, action: () -> Unit) = Button(this).apply {
        setText(label)
        setOnClickListener { action() }
    }

    private fun save(typed: String) {
        val origin = Address.normalise(typed)
        if (origin == null) {
            status.setText(R.string.address_bad)
            return
        }
        val store = Store(this)
        if (store.origin != null && store.origin != origin) {
            // Nothing from the old server goes to the new one, and the old one can't push here.
            store.deviceId?.let { Server.remove(store.origin!!, it) }
            Push.turnOff(this)
            store.serverKey = null
            CookieManager.getInstance().removeAllCookies(null)
            WebStorage.getInstance().deleteAllData()
        }
        store.origin = origin
        open("/")
    }

    private fun open(path: String) {
        if (Store(this).origin == null) return
        startActivity(
            Intent(this, MainActivity::class.java)
                .putExtra(Notifications.EXTRA_PATH, path)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP),
        )
        finish()
    }
}
