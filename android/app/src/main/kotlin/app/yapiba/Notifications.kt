package app.yapiba

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri

object Notifications {
    private const val CHANNEL = "messages"
    const val EXTRA_PATH = "app.yapiba.PATH"

    fun show(context: Context, notice: Notice) {
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(
                CHANNEL,
                context.getString(R.string.channel_messages),
                NotificationManager.IMPORTANCE_HIGH,
            ),
        )
        val open = Intent(context, MainActivity::class.java)
            // Makes each chat's PendingIntent its own; extras alone do not.
            .setData(Uri.fromParts("yapiba-notice", notice.tag, null))
            .putExtra(EXTRA_PATH, notice.path)
        val tap = PendingIntent.getActivity(
            context,
            0,
            open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val built = Notification.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.notification)
            .setContentTitle(notice.title ?: context.getString(R.string.new_message))
            .setContentText(notice.body)
            .setContentIntent(tap)
            .setAutoCancel(true)
            .setCategory(Notification.CATEGORY_MESSAGE)
            // Names and text stay off a locked screen unless the phone is set to show them.
            .setVisibility(Notification.VISIBILITY_PRIVATE)
        notice.at?.let { built.setWhen(it).setShowWhen(true) }
        manager.notify(notice.tag, 0, built.build())
    }
}
