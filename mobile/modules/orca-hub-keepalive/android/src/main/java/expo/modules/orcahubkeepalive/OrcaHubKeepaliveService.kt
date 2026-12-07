package expo.modules.orcahubkeepalive

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder

// Holds no logic: a foreground service keeps the process out of the freezer and Doze's network
// cut, so the JS socket that already receives host notifications stays open while the app is closed.
class OrcaHubKeepaliveService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val manager = getSystemService(NotificationManager::class.java)
    manager.createNotificationChannel(
      NotificationChannel(CHANNEL_ID, "常駐（通知の受信）", NotificationManager.IMPORTANCE_MIN).apply {
        setShowBadge(false)
      }
    )
    val launch = packageManager.getLaunchIntentForPackage(packageName)?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE)
    }
    val notification = Notification.Builder(this, CHANNEL_ID)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle("通知を受け取れる状態です")
      .setOngoing(true)
      .setContentIntent(launch)
      .build()
    startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
    return START_STICKY
  }

  companion object {
    const val CHANNEL_ID = "orca-hub-keepalive"
    const val NOTIFICATION_ID = 4107
  }
}
