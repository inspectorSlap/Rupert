package rupert.phone

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

class RupertFirebaseMessagingService : FirebaseMessagingService() {

    companion object {
        private const val TAG               = "RupertAI"
        const val CHANNEL_ID                = "rupert_alerts"
        private const val CHANNEL_NAME      = "Rupert Alerts"
        private const val CHANNEL_DESC      = "Notifications from Rupert AI"
        const val CHANNEL_PRIORITY_ID       = "rupert_priority"
        private const val CHANNEL_PRIORITY_NAME = "Rupert Priority Alerts"
        private var notificationId          = 1000
        private const val CAR_NOTIF_GROUP      = "rupert_car_msgs"
        private const val CAR_GROUP_SUMMARY_ID = 999   // stable ID for the collapsed summary

        /** Call once from MainActivity to ensure channels exist with correct settings. */
        fun createNotificationChannel(context: Context) {
            val mgr = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            // Recreate only a stale (low-importance) channel. Never delete unconditionally: Android 16 throws
            // if a foreground service (the sync worker's notification) is using it, which crashes the app on
            // open. createNotificationChannel on an existing id just updates name/description.
            val existing = mgr.getNotificationChannel(CHANNEL_ID)
            if (existing != null && existing.importance < NotificationManager.IMPORTANCE_HIGH) {
                try { mgr.deleteNotificationChannel(CHANNEL_ID) } catch (e: SecurityException) { Log.w(TAG, "Keep $CHANNEL_ID: ${e.message}") }
            }
            mgr.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, CHANNEL_NAME, NotificationManager.IMPORTANCE_HIGH).apply {
                    description = CHANNEL_DESC
                    enableVibration(true)
                    vibrationPattern = longArrayOf(0, 250, 100, 250)
                    enableLights(true)
                    setShowBadge(true)
                    lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
                }
            )
            // Priority channel for Android Auto MessagingStyle alerts
            if (mgr.getNotificationChannel(CHANNEL_PRIORITY_ID) == null) {
                mgr.createNotificationChannel(
                    NotificationChannel(CHANNEL_PRIORITY_ID, CHANNEL_PRIORITY_NAME, NotificationManager.IMPORTANCE_HIGH).apply {
                        enableVibration(true)
                        vibrationPattern = longArrayOf(0, 500, 200, 500)
                        lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
                    }
                )
            }
            // rupert_auto_chat must stay IMPORTANCE_HIGH — Android Auto only auto-announces
            // MessagingStyle reply prompts if the channel is high-importance.
            // Recreate if an old DEFAULT-importance version exists.
            val chatChannel = mgr.getNotificationChannel("rupert_auto_chat")
            if (chatChannel != null && chatChannel.importance < NotificationManager.IMPORTANCE_HIGH) {
                try { mgr.deleteNotificationChannel("rupert_auto_chat") } catch (e: SecurityException) { Log.w(TAG, "Keep rupert_auto_chat: ${e.message}") }
            }
            if (mgr.getNotificationChannel("rupert_auto_chat") == null) {
                mgr.createNotificationChannel(
                    NotificationChannel("rupert_auto_chat", "Rupert Chat", NotificationManager.IMPORTANCE_HIGH).apply {
                        enableVibration(false)
                        setShowBadge(false)
                    }
                )
            }
            Log.i(TAG, "Notification channels (re)created")
        }

        /**
         * Show the "Book It / Skip" confirmation notification.
         * Called from [onMessageReceived] (foreground) and from
         * [MainActivity.handleBookingConfirmIntent] (background/killed — notification tap).
         */
        fun showBookingConfirmNotification(
            context: Context,
            requestId: String,
            slotLabel: String,
            attendeeName: String,
            eventTitle: String = "",
        ) {
            val mgr     = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val notifId = requestId.hashCode()

            val tapPi = PendingIntent.getActivity(
                context, notifId + 2,
                Intent(context, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_SINGLE_TOP
                    putExtra("navigate_to", "notifications")
                },
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val confirmPi = PendingIntent.getBroadcast(
                context, notifId,
                Intent(BookingActionReceiver.ACTION_CONFIRM).apply {
                    setClass(context, BookingActionReceiver::class.java)
                    putExtra(BookingActionReceiver.EXTRA_REQUEST_ID, requestId)
                    putExtra(BookingActionReceiver.EXTRA_NOTIF_ID, notifId)
                },
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val cancelPi = PendingIntent.getBroadcast(
                context, notifId + 1,
                Intent(BookingActionReceiver.ACTION_CANCEL).apply {
                    setClass(context, BookingActionReceiver::class.java)
                    putExtra(BookingActionReceiver.EXTRA_REQUEST_ID, requestId)
                    putExtra(BookingActionReceiver.EXTRA_NOTIF_ID, notifId)
                },
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val confirmAction = NotificationCompat.Action.Builder(
                android.R.drawable.ic_menu_send, "Book It", confirmPi
            ).setShowsUserInterface(false).build()

            val cancelAction = NotificationCompat.Action.Builder(
                android.R.drawable.ic_delete, "Skip", cancelPi
            ).setShowsUserInterface(false).build()

            val msgText = buildString {
                if (attendeeName.isNotBlank()) { append(attendeeName); append(" — ") }
                append(slotLabel)
            }
            val rupertPerson = Person.Builder().setName("Rupert").build()
            val notifTitle   = if (eventTitle.isNotBlank()) "Confirm: $eventTitle" else "Meeting Request"

            val notification = NotificationCompat.Builder(context, CHANNEL_PRIORITY_ID)
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentTitle(notifTitle)
                .setContentText(msgText)
                .setStyle(
                    NotificationCompat.MessagingStyle(rupertPerson)
                        .setConversationTitle(notifTitle)
                        .addMessage(msgText, System.currentTimeMillis(), rupertPerson)
                )
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setAutoCancel(false)
                .setContentIntent(tapPi)  // tap body → Director tab
                .addAction(confirmAction)
                .addAction(cancelAction)
                .build()

            createNotificationChannel(context)
            mgr.notify(notifId, notification)
            Log.i(TAG, "Booking confirm notification shown: $slotLabel (title=$notifTitle)")
        }

        /**
         * Android Auto-native booking confirmation. Builds a MessagingStyle notification
         * with SEMANTIC_ACTION_REPLY so AA voice-prompts "Book [slot]? Reply yes or no."
         *
         * Stores the requestId in SharedPreferences so [RupertAutoMessagingReceiver] can
         * detect a voice "yes"/"no" and call confirmBookingWebhook directly — no LLM hop.
         */
        fun showCarBookingConfirmNotification(
            context: Context,
            requestId: String,
            slotLabel: String,
            attendeeName: String,
            eventTitle: String = "",
        ) {
            // Persist the pending booking so the reply receiver can act on it
            context.getSharedPreferences("rupert_prefs", Context.MODE_PRIVATE)
                .edit()
                .putString("pending_booking_request_id", requestId)
                .putString("pending_booking_slot_label", slotLabel)
                .apply()

            val mgr     = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val notifId = requestId.hashCode()
            createNotificationChannel(context)

            val displayTitle = eventTitle.ifBlank { attendeeName.ifBlank { "Booking Confirmation" } }
            val msgBody = buildString {
                if (eventTitle.isNotBlank()) append(eventTitle).append(" — ")
                append(slotLabel)
                append(". Reply yes to confirm or no to skip.")
            }

            val remoteInput = RemoteInput.Builder(RupertAutoMessagingReceiver.KEY_REPLY)
                .setLabel("yes or no")
                .build()

            val replyPi = android.app.PendingIntent.getBroadcast(
                context, notifId,
                Intent(RupertAutoMessagingReceiver.ACTION_REPLY).apply {
                    setClass(context, RupertAutoMessagingReceiver::class.java)
                },
                android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_MUTABLE
            )

            val tapPi = android.app.PendingIntent.getActivity(
                context, notifId + 1,
                Intent(context, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_SINGLE_TOP
                    putExtra("navigate_to", "notifications")
                },
                android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_IMMUTABLE
            )

            val replyAction = NotificationCompat.Action.Builder(
                android.R.drawable.ic_menu_send, "Reply", replyPi
            )
                .addRemoteInput(remoteInput)
                .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
                .setShowsUserInterface(false)
                .build()

            val rupertPerson = androidx.core.app.Person.Builder().setName("Rupert").build()

            val notification = NotificationCompat.Builder(context, CHANNEL_PRIORITY_ID)
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentTitle("Confirm: $displayTitle")
                .setContentText(msgBody)
                .setStyle(
                    NotificationCompat.MessagingStyle(rupertPerson)
                        .setConversationTitle("Confirm: $displayTitle")
                        .addMessage(msgBody, System.currentTimeMillis(), rupertPerson)
                )
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setAutoCancel(false)
                .setContentIntent(tapPi)
                .addAction(replyAction)
                .build()

            mgr.notify(notifId, notification)
            Log.i(TAG, "Car booking confirm notification shown: $slotLabel (requestId=$requestId)")
        }
    }

    // ── Token lifecycle ───────────────────────────────────────────────────────

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        Log.i(TAG, "FCM token refreshed — registering with Life")
        TokenRegistration.enqueue(this)
    }

    // ── Incoming messages ─────────────────────────────────────────────────────

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)

        // Silent sync trigger from the web dashboard
        if (message.data["type"] == "sync") {
            Log.i(TAG, "Sync request received via FCM — running immediate sync")
            triggerImmediateSync()
            return
        }

        // Actionable booking confirmation — show Confirm/Skip buttons.
        // Only handle here when app is in the foreground; background/killed case is
        // handled by MainActivity.handleBookingConfirmIntent() on notification tap.
        if (message.data["type"] == "booking_confirm") {
            val requestId    = message.data["requestId"] ?: return
            val slotLabel    = message.data["slotLabel"] ?: ""
            val attendeeName = message.data["attendeeName"] ?: ""
            val eventTitle   = message.data["title"] ?: ""
            showBookingConfirmNotification(this, requestId, slotLabel, attendeeName, eventTitle)
            return
        }

        // Car-native booking confirmation — sent when you are in_transit (driving).
        // Data-only so onMessageReceived always fires; we build a SEMANTIC_ACTION_REPLY
        // notification that Android Auto can voice-prompt. The requestId is stored in
        // SharedPreferences so RupertAutoMessagingReceiver can short-circuit to direct
        // HTTP confirm on a "yes" / "no" voice reply.
        if (message.data["type"] == "car_booking_confirm") {
            val requestId    = message.data["requestId"] ?: return
            val slotLabel    = message.data["slotLabel"] ?: ""
            val attendeeName = message.data["attendeeName"] ?: ""
            val eventTitle   = message.data["title"] ?: ""
            showCarBookingConfirmNotification(this, requestId, slotLabel, attendeeName, eventTitle)
            return
        }

        val title = message.notification?.title
            ?: message.data["title"]
            ?: "Rupert"
        val body = message.notification?.body
            ?: message.data["body"]
            ?: return   // nothing to show

        Log.i(TAG, "Push received: $title — $body")

        // High-priority alerts get a MessagingStyle notification for Android Auto
        if (message.data["priority"] == "high") {
            showCarNotification(title, body)
        } else {
            showNotification(title, body, message.data["route"])  // route → PWA deep-link surface
        }
    }

    private fun triggerImmediateSync() {
        val net = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        val req = OneTimeWorkRequestBuilder<SyncCoordinatorWorker>()
            .setConstraints(net)
            // Expedited so the FCM-driven sync runs even under Doze / app-standby.
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            .build()
        WorkManager.getInstance(applicationContext).enqueueUniqueWork(
            SyncCoordinatorWorker.WORK_NAME,
            ExistingWorkPolicy.REPLACE,
            req
        )
        Log.i(TAG, "SyncCoordinator enqueued")
    }

    private fun showCarNotification(title: String, body: String) {
        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        createNotificationChannel(this)
        ensureCarGroupSummary(mgr)

        // Reply action — MessagingStyle + SEMANTIC_ACTION_REPLY is the modern replacement
        // for the deprecated CarExtender.UnreadConversation. Android Auto recognises it as
        // a voice-replyable chat notification and doesn't crash some cars' screens.
        val remoteInput = RemoteInput.Builder(RupertAutoMessagingReceiver.KEY_REPLY)
            .setLabel("Reply to Rupert")
            .build()
        val replyPi = PendingIntent.getBroadcast(
            this, notificationId + 1,
            Intent(RupertAutoMessagingReceiver.ACTION_REPLY).apply {
                setClass(this@RupertFirebaseMessagingService, RupertAutoMessagingReceiver::class.java)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        )
        val replyAction = NotificationCompat.Action.Builder(
            android.R.drawable.ic_menu_send, "Reply", replyPi
        )
            .addRemoteInput(remoteInput)
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
            .setShowsUserInterface(false)
            .build()

        val rupertPerson = Person.Builder().setName("Rupert").build()

        val tapIntent = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP
                putExtra("navigate_to", "notifications")
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notification = NotificationCompat.Builder(this, CHANNEL_PRIORITY_ID)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(
                NotificationCompat.MessagingStyle(rupertPerson)
                    .setConversationTitle(title)
                    .addMessage(body, System.currentTimeMillis(), rupertPerson)
            )
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)
            .setContentIntent(tapIntent)
            .setGroup(CAR_NOTIF_GROUP)   // group so phone tray collapses these
            .addAction(replyAction)
            .build()

        mgr.notify(notificationId++, notification)
    }

    /**
     * Posts (or updates) the collapsed group summary that appears in the phone notification
     * tray when multiple Rupert car messages are stacked. Android Auto ignores group
     * summaries entirely and still reads each individual notification — so the car UX
     * is unchanged while the phone tray stays clean.
     */
    private fun ensureCarGroupSummary(mgr: NotificationManager) {
        val tapPi = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP
                putExtra("navigate_to", "notifications")
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val summary = NotificationCompat.Builder(this, CHANNEL_PRIORITY_ID)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle("Rupert")
            .setContentText("Messages from Rupert")
            .setGroup(CAR_NOTIF_GROUP)
            .setGroupSummary(true)
            .setAutoCancel(true)
            .setContentIntent(tapPi)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
        mgr.notify(CAR_GROUP_SUMMARY_ID, summary)
    }

    private fun showNotification(title: String, body: String, route: String? = null) {
        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        // Ensure channel exists (belt-and-suspenders in case service starts before Activity)
        createNotificationChannel(this)

        // Tap DRIVES to the PWA (the real destination) instead of the Director app's own tab.
        // Optional `route` deep-links to a surface (…/?open=signals); the PWA reads it on load.
        val pwaUrl = Config.WEB_APP_URL +
            (route?.takeIf { it.isNotBlank() }?.let { "/?open=${Uri.encode(it)}" } ?: "")
        val tapIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(Intent.ACTION_VIEW, Uri.parse(pwaUrl)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_MAX)          // MAX = always heads-up
            .setDefaults(NotificationCompat.DEFAULT_ALL)           // sound + vibration + lights
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)   // show on lock screen
            .setAutoCancel(true)
            .setContentIntent(tapIntent)
            .build()

        mgr.notify(notificationId++, notification)
    }
}
