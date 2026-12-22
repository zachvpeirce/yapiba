package app.yapiba

import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

/** What the distributor tells us, with the app open or closed. Nothing here is logged. */
class PushServiceImpl : PushService() {
    override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
        val keys = endpoint.pubKeySet ?: return
        val store = Store(this)
        val new = Endpoint(endpoint.url, keys.pubKey, keys.auth)
        // Registering again at launch usually gives the same one back.
        if (store.endpoint != new) store.endpoint = new
        Server.sync(this)
    }

    override fun onMessage(message: PushMessage, instance: String) {
        // One that did not decrypt with our keys did not come from our server.
        if (message.decrypted) Notifications.show(this, Notice.parse(message.content))
    }

    // An endpoint from before may still work, so it is kept. The next launch asks again.
    override fun onRegistrationFailed(reason: FailedReason, instance: String) = Unit

    override fun onUnregistered(instance: String) {
        Store(this).endpoint = null
    }
}
