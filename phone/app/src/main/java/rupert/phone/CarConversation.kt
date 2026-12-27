package rupert.phone

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * Persistent conversation history for the Android Auto car chat session.
 * Stored in SharedPreferences so it survives service restarts mid-conversation.
 * Accessible from both RupertMediaBrowserService and RupertAutoMessagingReceiver.
 */
object CarConversation {

    private const val PREFS       = "car_chat_v1"
    private const val KEY_HISTORY = "history"
    private const val MAX_TURNS   = 8  // last 4 exchanges — enough context without bloating the prompt

    // Turns Life says not to keep, because they hold client data. In memory only, and gone with the conversation.
    private val temporary = mutableListOf<JSONObject>()

    /** The question Rupert is still answering. The screen shows it; it is stored only once Life says the turn can be kept. */
    @Volatile var asking: String? = null

    @Synchronized fun rememberTemporarily(question: String, answer: String) {
        for ((role, text) in listOf("user" to question, "assistant" to answer)) {
            temporary.add(turn(role, text).put("transient", true))
        }
    }

    @Synchronized fun forgetTemporary() = temporary.clear()

    /** What Life is sent with the next question: the stored turns, then the temporary ones. */
    @Synchronized fun forRequest(context: Context): JSONArray =
        getHistory(context).also { history -> temporary.forEach { history.put(it) } }

    /** What the car's screen shows. */
    fun forScreen(context: Context): JSONArray =
        getHistory(context).also { history -> asking?.let { history.put(turn("user", it)) } }

    private fun turn(role: String, content: String) = JSONObject().put("role", role).put("content", content)

    fun getHistory(context: Context): JSONArray {
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(KEY_HISTORY, "[]") ?: "[]"
        return try { JSONArray(raw) } catch (_: Exception) { JSONArray() }
    }

    fun appendTurn(context: Context, role: String, content: String) {
        val history = getHistory(context)
        history.put(turn(role, content))
        // Trim to last MAX_TURNS entries
        val trimmed = JSONArray()
        val start = maxOf(0, history.length() - MAX_TURNS)
        for (i in start until history.length()) trimmed.put(history.get(i))
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit().putString(KEY_HISTORY, trimmed.toString()).apply()
    }

    fun clear(context: Context) {
        forgetTemporary()
        asking = null
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit().remove(KEY_HISTORY).apply()
    }
}
