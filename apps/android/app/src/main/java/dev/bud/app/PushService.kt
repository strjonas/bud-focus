package dev.bud.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

class PushService: FirebaseMessagingService() {
    override fun onNewToken(token: String) { Store(this).setPushToken(token); Sync.enqueue(this) }
    override fun onMessageReceived(message: RemoteMessage) {
        if (message.data["type"] != "policy_changed") return
        Store(this).recordPush()
        // Visible receipt accompanies high-priority FCM, as required by Android.
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("sync","Focus schedule updates",NotificationManager.IMPORTANCE_DEFAULT))
        val open = PendingIntent.getActivity(this,0,Intent(this,MainActivity::class.java),PendingIntent.FLAG_IMMUTABLE)
        manager.notify(1,Notification.Builder(this,"sync").setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle("Bud focus schedule updated").setContentText("Checking your paired account for the new schedule.")
            .setContentIntent(open).setAutoCancel(true).build())
        try { Sync.fetch(this) } catch (_: Exception) { Sync.enqueue(this) }
    }
}
