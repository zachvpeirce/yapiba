package app.yapiba

import android.content.Context
import android.os.Build
import android.webkit.CookieManager
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * The few calls the app makes itself, signed in with the web view's own cookie. A practice server
 * needs no sign-in and sets none, so a missing cookie is left for the server to judge.
 */
object Server {
    enum class Outcome {
        /** The server has this device. */
        ON,

        /** It had it, and the owner has since turned it off or removed it. */
        REMOVED,

        /** Nothing to do yet, or the server could not be asked. */
        LATER,
    }

    /** Makes the two sides agree. Quietly does nothing until the owner has signed in. */
    fun sync(context: Context, done: (Outcome) -> Unit = {}) {
        val store = Store(context.applicationContext)
        val origin = store.origin
        val endpoint = store.endpoint
        if (origin == null || endpoint == null) return done(Outcome.LATER)
        thread {
            done(
                runCatching {
                    val id = store.deviceId
                    if (store.registered && id != null) {
                        val listed = Push.listed(get(origin) ?: return@runCatching Outcome.LATER, id)
                        if (listed) Outcome.ON else Outcome.REMOVED
                    } else {
                        subscribe(store, origin, endpoint)
                    }
                }.getOrDefault(Outcome.LATER),
            )
        }
    }

    /** Asks for the server's public key, keeps it, and then carries on either way. */
    fun fetchKey(context: Context, then: () -> Unit) {
        val store = Store(context.applicationContext)
        val origin = store.origin ?: return then()
        thread {
            runCatching { get(origin)?.opt("publicKey") as? String }
                .getOrNull()
                ?.let { store.serverKey = it }
            then()
        }
    }

    /** Ends a registration. The cookie is read now, so the caller may then clear it. */
    fun remove(origin: String, id: String) {
        val cookie = CookieManager.getInstance().getCookie(origin)
        thread { runCatching { call(origin, cookie, "DELETE", SUBSCRIBE, JSONObject().put("id", id)) } }
    }

    private fun subscribe(store: Store, origin: String, endpoint: Endpoint): Outcome {
        val cookie = CookieManager.getInstance().getCookie(origin)
        val body = JSONObject()
            .put("endpoint", endpoint.url)
            .put("keys", JSONObject().put("p256dh", endpoint.p256dh).put("auth", endpoint.auth))
            .put("name", "Yapiba app on ${Build.MODEL}".take(60))
        val answer = call(origin, cookie, "POST", SUBSCRIBE, body) ?: return Outcome.LATER
        val id = answer.opt("id") as? String ?: return Outcome.LATER
        // The address or endpoint may have changed while this was on its way.
        if (store.origin != origin || store.endpoint != endpoint) return Outcome.LATER
        val before = store.deviceId
        store.deviceId = id
        store.registered = true
        if (before != null && before != id) remove(origin, before)
        return Outcome.ON
    }

    private fun get(origin: String): JSONObject? =
        call(origin, CookieManager.getInstance().getCookie(origin), "GET", "/api/push", null)

    /** The answer, or null for anything but a success. */
    private fun call(
        origin: String,
        cookie: String?,
        method: String,
        path: String,
        body: JSONObject?,
    ): JSONObject? {
        val connection = URL(origin + path).openConnection() as HttpURLConnection
        return try {
            connection.requestMethod = method
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 15_000
            connection.readTimeout = 15_000
            connection.setRequestProperty("Origin", origin)
            if (cookie != null) connection.setRequestProperty("Cookie", cookie)
            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(body.toString().toByteArray()) }
            }
            if (connection.responseCode !in 200..299) return null
            JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
        } finally {
            connection.disconnect()
        }
    }

    private const val SUBSCRIBE = "/api/push/subscribe"
}
