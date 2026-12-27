package rupert.phone

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.RemoteInput
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

class RupertAutoMessagingReceiver : BroadcastReceiver() {

    companion object {
        private const val TAG           = "RupertAuto"
        const val ACTION_PLAY_ALERT     = BuildConfig.APPLICATION_ID + ".PLAY_ALERT"
        const val ACTION_REPLY          = BuildConfig.APPLICATION_ID + ".REPLY"
        const val EXTRA_ALERT_TITLE     = "alert_title"
        const val EXTRA_ALERT_TEXT      = "alert_text"
        const val KEY_REPLY             = "auto_reply_text"

        private const val PREFS_NAME            = "rupert_prefs"
        private const val KEY_PENDING_REQUEST_ID = "pending_booking_request_id"
        private const val KEY_PENDING_SLOT_LABEL = "pending_booking_slot_label"

        private val CONFIRM_WORDS = setOf("yes", "yeah", "yep", "confirm", "book", "book it", "sure", "ok", "okay", "do it")
        private val CANCEL_WORDS  = setOf("no", "nope", "cancel", "skip", "abort", "don't", "dont", "nevermind", "never mind")

        private val http = OkHttpClient()
    }

    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            ACTION_PLAY_ALERT -> {
                val title = intent.getStringExtra(EXTRA_ALERT_TITLE) ?: "Priority Alert"
                val text  = intent.getStringExtra(EXTRA_ALERT_TEXT)  ?: return
                context.startService(
                    Intent(context, RupertMediaBrowserService::class.java).apply {
                        action = RupertMediaBrowserService.ACTION_PLAY_ALERT
                        putExtra(RupertMediaBrowserService.EXTRA_ALERT_TITLE, title)
                        putExtra(RupertMediaBrowserService.EXTRA_ALERT_TEXT,  text)
                    }
                )
            }

            ACTION_REPLY -> {
                val replyText = RemoteInput.getResultsFromIntent(intent)
                    ?.getCharSequence(KEY_REPLY)?.toString()?.trim()
                if (replyText.isNullOrBlank()) {
                    Log.w(TAG, "ACTION_REPLY received with empty text — ignoring")
                    return
                }
                Log.i(TAG, "ACTION_REPLY: \"$replyText\"")

                // Check for a pending booking confirmation first.
                // If one is waiting, a simple yes/no routes directly to the booking
                // webhook without involving Rupert's LLM.
                val prefs     = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val requestId = prefs.getString(KEY_PENDING_REQUEST_ID, null)

                if (!requestId.isNullOrBlank()) {
                    val normalized = replyText.lowercase().trim()
                    val action = when {
                        CONFIRM_WORDS.any { normalized == it || normalized.startsWith(it) } -> "confirm"
                        CANCEL_WORDS.any  { normalized == it || normalized.startsWith(it) } -> "abort"
                        else -> null
                    }

                    if (action != null) {
                        Log.i(TAG, "Booking reply detected: $action for requestId=$requestId")
                        // Clear the pending booking immediately so a second reply doesn't re-fire
                        prefs.edit().remove(KEY_PENDING_REQUEST_ID).remove(KEY_PENDING_SLOT_LABEL).apply()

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
                                    Log.i(TAG, "Booking $action via AA: HTTP ${resp.code}")
                                }

                                // Speak the result back through the car
                                val ttsText = if (action == "confirm") "Booking confirmed." else "Booking cancelled."
                                context.startService(
                                    Intent(context, RupertMediaBrowserService::class.java).apply {
                                        this.action = RupertMediaBrowserService.ACTION_PLAY_ALERT
                                        putExtra(RupertMediaBrowserService.EXTRA_ALERT_TITLE, "Rupert")
                                        putExtra(RupertMediaBrowserService.EXTRA_ALERT_TEXT,  ttsText)
                                    }
                                )
                            } catch (e: Exception) {
                                Log.e(TAG, "Booking $action via AA failed: ${e.message}")
                            } finally {
                                pending.finish()
                            }
                        }
                        return
                    }
                    // Reply wasn't a clear yes/no — fall through to normal chat so Rupert
                    // can handle it with full context (the pending booking is still in prefs)
                    Log.i(TAG, "Booking pending but reply ambiguous — forwarding to chat: \"$replyText\"")
                }

                // Normal chat reply — forward to the service which owns chat history + TTS
                context.startService(
                    Intent(context, RupertMediaBrowserService::class.java).apply {
                        action = RupertMediaBrowserService.ACTION_CHAT_REPLY
                        putExtra(RupertMediaBrowserService.EXTRA_REPLY_TEXT, replyText)
                    }
                )
            }
        }
    }
}
