package app.yapiba

import android.content.Context
import android.content.SharedPreferences

/** What the app keeps: the address and this device's push endpoint. No Beeper or Matrix secrets. */
class Store(context: Context) {
    private val prefs = context.getSharedPreferences("yapiba", Context.MODE_PRIVATE)

    /** Calls back on any change while the returned function has not been run. */
    fun watch(changed: () -> Unit): () -> Unit {
        // Android holds listeners weakly; the function returned here keeps this one alive.
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, _ -> changed() }
        prefs.registerOnSharedPreferenceChangeListener(listener)
        return { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
    }

    var origin: String?
        get() = prefs.getString("origin", null)
        set(value) = prefs.edit().putString("origin", value).apply()

    var endpoint: Endpoint?
        get() {
            val url = prefs.getString("endpoint", null) ?: return null
            val p256dh = prefs.getString("p256dh", null) ?: return null
            val auth = prefs.getString("auth", null) ?: return null
            return Endpoint(url, p256dh, auth)
        }
        set(value) = prefs.edit()
            .putString("endpoint", value?.url)
            .putString("p256dh", value?.p256dh)
            .putString("auth", value?.auth)
            .putBoolean("registered", false)
            .apply()

    /** Whether the server has accepted the endpoint. */
    var registered: Boolean
        get() = prefs.getBoolean("registered", false)
        set(value) = prefs.edit().putBoolean("registered", value).apply()

    /** The server's name for this device. */
    var deviceId: String?
        get() = prefs.getString("deviceId", null)
        set(value) = prefs.edit().putString("deviceId", value).apply()

    /** The server's public push key, which some distributors want when registering. */
    var serverKey: String?
        get() = prefs.getString("serverKey", null)
        set(value) = prefs.edit().putString("serverKey", value).apply()

    /** After signing out, or with another server, what was agreed before no longer counts. */
    fun forgetRegistration() {
        registered = false
        deviceId = null
    }
}

data class Endpoint(val url: String, val p256dh: String, val auth: String)
