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
        UnifiedPush.tryUseCurrentOrDefaultDistributor(activity) { found ->
            if (found) register(activity, said) else choose(activity, said)
        }
    }

    private fun choose(activity: Activity, said: (String) -> Unit) {
        val distributors = UnifiedPush.getDistributors(activity)
        if (distributors.isEmpty()) return said(activity.getString(R.string.push_no_distributor))
        AlertDialog.Builder(activity)
            .setTitle(R.string.push_pick)
            .setItems(distributors.toTypedArray()) { _, which ->
                UnifiedPush.saveDistributor(activity, distributors[which])
                register(activity, said)
            }
            .show()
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
