package rupert.phone

import android.content.Intent
import android.util.Log
import androidx.car.app.CarContext
import androidx.car.app.Screen
import androidx.car.app.model.Action
import androidx.car.app.model.ActionStrip
import androidx.car.app.model.ItemList
import androidx.car.app.model.ListTemplate
import androidx.car.app.model.Row
import androidx.car.app.model.Template
import java.lang.ref.WeakReference

/**
 * Android Auto chat screen — shows the live conversation history with Rupert
 * and provides Start / New Chat actions.
 *
 * Voice replies flow through the CarExtender notification, which is the
 * correct Android Auto voice-input mechanism while driving. The screen
 * refreshes automatically after each turn via [notifyUpdate].
 */
class ChatScreen(carContext: CarContext) : Screen(carContext) {

    companion object {
        private const val TAG = "RupertAuto"
        private var _instance: WeakReference<ChatScreen>? = null

        /** Called by RupertMediaBrowserService after each chat turn to refresh the screen. */
        fun notifyUpdate() {
            _instance?.get()?.invalidate()
        }
    }

    init {
        _instance = WeakReference(this)
    }

    override fun onGetTemplate(): Template {
        return try {
            buildTemplate()
        } catch (e: Exception) {
            // Never let an exception propagate to the Car App host — that crashes the session.
            Log.e(TAG, "ChatScreen.onGetTemplate failed: ${e.message}", e)
            buildErrorTemplate()
        }
    }

    private fun buildTemplate(): Template {
        // Use applicationContext for SharedPreferences — CarContext is a ContextWrapper
        // but SharedPreferences access is safer through the underlying application context.
        val appCtx = carContext.applicationContext
        val history = CarConversation.forScreen(appCtx)
        val listBuilder = ItemList.Builder()

        if (history.length() == 0) {
            listBuilder.addItem(
                Row.Builder()
                    .setTitle("Ready when you are")
                    .addText("Tap \"Start Briefing\" for a quick rundown, or ask anything")
                    .build()
            )
        } else {
            val maxVisible = 6
            val start = maxOf(0, history.length() - maxVisible)
            for (i in start until history.length()) {
                val msg     = history.optJSONObject(i) ?: continue
                val role    = msg.optString("role")
                val content = msg.optString("content")
                val label   = if (role == "user") "You" else "Rupert"
                listBuilder.addItem(
                    Row.Builder()
                        .setTitle(label)
                        .addText(content.take(120))
                        .build()
                )
            }
        }

        val actionLabel = if (history.length() == 0) "Start Briefing" else "New Chat"
        val startAction = Action.Builder()
            .setTitle(actionLabel)
            .setOnClickListener {
                try {
                    // Use applicationContext to start the service — avoids IPC
                    // permission issues that can arise from CarContext.startService()
                    // on some head unit implementations.
                    carContext.applicationContext.startService(
                        Intent(carContext.applicationContext, RupertMediaBrowserService::class.java)
                            .apply { action = RupertMediaBrowserService.ACTION_START_CHAT }
                    )
                } catch (e: Exception) {
                    Log.e(TAG, "ChatScreen: failed to start chat service: ${e.message}", e)
                }
            }
            .build()

        return ListTemplate.Builder()
            .setTitle("Talk to Rupert")
            .setHeaderAction(Action.APP_ICON)
            .setSingleList(listBuilder.build())
            .setActionStrip(ActionStrip.Builder().addAction(startAction).build())
            .build()
    }

    private fun buildErrorTemplate(): Template {
        val listBuilder = ItemList.Builder()
        listBuilder.addItem(
            Row.Builder()
                .setTitle("Rupert")
                .addText("Something went wrong. Please try again.")
                .build()
        )
        return ListTemplate.Builder()
            .setTitle("Talk to Rupert")
            .setHeaderAction(Action.APP_ICON)
            .setSingleList(listBuilder.build())
            .build()
    }
}
