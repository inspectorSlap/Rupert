package rupert.phone

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

class BookingActionReceiver : BroadcastReceiver() {

    companion object {
        const val ACTION_CONFIRM = BuildConfig.APPLICATION_ID + ".BOOKING_CONFIRM"
        const val ACTION_CANCEL  = BuildConfig.APPLICATION_ID + ".BOOKING_CANCEL"
        const val EXTRA_REQUEST_ID = "requestId"
        const val EXTRA_NOTIF_ID   = "notifId"
        private const val TAG = "BookingAction"
        private val http = OkHttpClient()
    }

    override fun onReceive(context: Context, intent: Intent) {
        val requestId = intent.getStringExtra(EXTRA_REQUEST_ID) ?: return
        val notifId   = intent.getIntExtra(EXTRA_NOTIF_ID, -1)
        val action    = when (intent.action) {
            ACTION_CONFIRM -> "confirm"
            ACTION_CANCEL  -> "abort"
            else           -> return
        }

        val mgr = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (notifId != -1) mgr.cancel(notifId)

        val pending = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val body = JSONObject().apply {
                    put("requestId", requestId)
                    put("action", action)
                }.toString().toRequestBody("application/json".toMediaType())

                val req = Request.Builder()
                    .url(Config.CONFIRM_BOOKING_URL)
                    .addHeader("Authorization", "Bearer ${Config.BRIDGE_SECRET}")
                    .post(body)
                    .build()

                http.newCall(req).execute().use { resp ->
                    Log.i(TAG, "booking $action: HTTP ${resp.code}")
                }

                val followUpMsg = if (action == "confirm") "Meeting request sent ✓" else "Booking cancelled"
                showFollowUp(context, mgr, followUpMsg)
            } catch (e: Exception) {
                Log.e(TAG, "booking $action failed: ${e.message}")
            } finally {
                pending.finish()
            }
        }
    }

    private fun showFollowUp(context: Context, mgr: NotificationManager, message: String) {
        val notif = NotificationCompat.Builder(context, RupertFirebaseMessagingService.CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle("Rupert")
            .setContentText(message)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setAutoCancel(true)
            .build()
        mgr.notify(System.currentTimeMillis().toInt(), notif)
    }
}
