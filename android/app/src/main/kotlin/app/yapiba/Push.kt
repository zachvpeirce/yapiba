package app.yapiba

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import org.json.JSONObject
import org.unifiedpush.android.connector.UnifiedPush

/** Asking a distributor for an endpoint. */
object Push {
    fun turnOn(activity: Activity, said: (String) -> Unit) {
        if (Build.VERSION.SDK_INT >= 33 &&
            activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        }
        val distributors = UnifiedPush.getDistributors(activity)
        if (distributors.isEmpty()) return said(activity.getString(R.string.push_no_distributor))
        val known = only(distributors, UnifiedPush.getSavedDistributor(activity))
        if (known != null) return use(activity, known, said)
        choose(activity, distributors) { use(activity, it, said) }
    }

    /** Moves to another distributor. The new endpoint then replaces the old one on the server. */
    fun change(activity: Activity, said: (String) -> Unit) {
        choose(activity, UnifiedPush.getDistributors(activity)) {
            if (it != UnifiedPush.getSavedDistributor(activity)) {
                UnifiedPush.removeDistributor(activity)
                // The device's id is kept, so that the server forgets the old entry.
                Store(activity).endpoint = null
                use(activity, it, said)
            }
        }
    }

    /** The distributor to use without asking: the one in use, or else the only one there is. */
    fun only(distributors: List<String>, saved: String?): String? =
        saved?.takeIf { it in distributors } ?: distributors.singleOrNull()

    /** What to call a distributor. Ours is this app itself, which stands for Google. */
    fun name(context: Context, distributor: String): String {
        if (distributor == context.packageName) return context.getString(R.string.push_google)
        val packages = context.packageManager
        return runCatching {
            packages.getApplicationLabel(packages.getApplicationInfo(distributor, 0)).toString()
        }.getOrDefault(distributor)
    }

    private fun choose(activity: Activity, distributors: List<String>, chosen: (String) -> Unit) {
        AlertDialog.Builder(activity)
            .setTitle(R.string.push_pick)
            .setItems(distributors.map { name(activity, it) }.toTypedArray()) { _, which ->
                chosen(distributors[which])
            }
            .show()
    }

    private fun use(activity: Activity, distributor: String, said: (String) -> Unit) {
        UnifiedPush.saveDistributor(activity, distributor)
        register(activity, said)
    }

    private fun register(activity: Activity, said: (String) -> Unit) {
        Server.fetchKey(activity) {
            activity.runOnUiThread {
                runCatching { again(activity) }
                    .onSuccess { said(activity.getString(R.string.push_waiting)) }
                    .onFailure { said(activity.getString(R.string.push_failed, it.javaClass.simpleName)) }
            }
        }
    }

    /**
     * Asks again where a distributor was chosen but gave no endpoint. Google gives none without
     * the server's key, which can only be asked for once signed in.
     */
    fun finish(context: Context) {
        if (Store(context).endpoint != null || UnifiedPush.getSavedDistributor(context) == null) return
        Server.fetchKey(context) { runCatching { again(context) } }
    }

    /** Registers with the distributor already chosen. */
    fun again(context: Context) =
        UnifiedPush.register(context, messageForDistributor = "Yapiba", vapid = Store(context).serverKey)

    fun turnOff(context: Context) {
        UnifiedPush.unregister(context)
        Store(context).apply {
            endpoint = null
            deviceId = null
        }
    }

    /** Whether the server's answer to `GET /api/push` still names this device. */
    fun listed(answer: JSONObject, id: String): Boolean {
        val devices = answer.getJSONArray("devices")
        return (0 until devices.length()).any { devices.getJSONObject(it).getString("id") == id }
    }
}
