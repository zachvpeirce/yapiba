package app.yapiba

import org.unifiedpush.android.embedded_fcm_distributor.EmbeddedDistributorReceiver

/**
 * Delivery through Google's own push service, offered as one more UnifiedPush distributor. The
 * library's receiver steps aside when another distributor is installed, so this one stands in for
 * it (see the manifest) and the owner can choose either.
 */
class GoogleDistributor : EmbeddedDistributorReceiver()
