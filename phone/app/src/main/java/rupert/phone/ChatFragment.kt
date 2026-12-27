package rupert.phone

import android.os.Bundle
import android.util.Log
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.isVisible
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class ChatFragment : Fragment() {

    companion object {
        private const val TAG = "RupertAI"
    }

    private data class Message(val role: String, val text: String, val timestamp: Date = Date(), val temporary: Boolean = false)

    // In memory only. A temporary turn holds client data, and Life is told so when it comes back with the next question.
    private val history = mutableListOf<Message>()

    private lateinit var messagesContainer: LinearLayout
    private lateinit var scrollView:        ScrollView
    private lateinit var inputField:        EditText
    private lateinit var sendBtn:           View
    private lateinit var statusView:        TextView

    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, savedInstanceState: Bundle?): View =
        inflater.inflate(R.layout.fragment_chat, container, false)

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)

        messagesContainer = view.findViewById(R.id.chatMessages)
        scrollView        = view.findViewById(R.id.chatScrollView)
        inputField        = view.findViewById(R.id.chatInput)
        sendBtn           = view.findViewById(R.id.chatSendBtn)
        statusView        = view.findViewById(R.id.chatStatus)

        sendBtn.setOnClickListener { sendMessage() }

        inputField.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_SEND) {
                sendMessage()
                true
            } else false
        }
    }

    private fun sendMessage() {
        val text = inputField.text.toString().trim()
        if (text.isEmpty()) return

        inputField.text.clear()
        showMessage(Message("user", text))
        setLoading(true)

        lifecycleScope.launch {
            try {
                val (reply, temporary) = try {
                    callBridgeChat(text)
                } catch (e: Exception) {
                    history.add(Message("user", text))
                    throw e
                }
                history.add(Message("user", text, temporary = temporary))
                appendMessage(Message("assistant", reply, temporary = temporary))
            } catch (e: Exception) {
                Log.w(TAG, "Chat error: ${e.message}")
                appendMessage(Message("assistant", "Something went wrong. Try again."))
            } finally {
                setLoading(false)
            }
        }
    }

    /** Rupert's answer, and whether the turn is temporary. */
    private suspend fun callBridgeChat(message: String): Pair<String, Boolean> = withContext(Dispatchers.IO) {
        val historyArray = JSONArray()
        history.forEach { msg ->
            historyArray.put(JSONObject().apply {
                put("role", msg.role)
                put("content", msg.text)
                if (msg.temporary) put("transient", true)
            })
        }

        val body = JSONObject().apply {
            put("message", message)
            put("history", historyArray)
        }.toString()

        val conn = URL(Config.BRIDGE_CHAT_URL).openConnection() as HttpURLConnection
        conn.apply {
            requestMethod        = "POST"
            doOutput             = true
            connectTimeout       = 10_000
            readTimeout          = 90_000  // Claude with tools can take 60–90s
            setRequestProperty("Content-Type", "application/json")
            setRequestProperty("Authorization", "Bearer ${Config.BRIDGE_SECRET}")
        }

        OutputStreamWriter(conn.outputStream).use { it.write(body) }

        val responseCode = conn.responseCode
        val responseBody = conn.inputStream.bufferedReader().readText()

        if (responseCode != 200) {
            Log.w(TAG, "bridgeChat HTTP $responseCode: $responseBody")
            throw Exception("Server error ($responseCode)")
        }

        val answer = JSONObject(responseBody)
        answer.optString("text", "No response") to answer.optBoolean("transient")
    }

    private fun appendMessage(msg: Message) {
        history.add(msg)
        showMessage(msg)
    }

    private fun showMessage(msg: Message) {
        val ctx  = requireContext()
        val view = TextView(ctx).apply {
            text     = msg.text
            textSize = 14f
            setTextColor(if (msg.role == "user") 0xFFEEEEEE.toInt() else 0xFFAAAAAA.toInt())

            val timeFmt = SimpleDateFormat("h:mm a", Locale.US).format(msg.timestamp)
            val isUser  = msg.role == "user"

            setPadding(dpToPx(14), dpToPx(10), dpToPx(14), dpToPx(10))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                setMargins(0, 0, 0, dpToPx(8))
            }

            setBackgroundColor(if (isUser) 0xFF1A1A1A.toInt() else 0xFF111111.toInt())

            // Prepend role label
            val prefix = if (isUser) "YOU  $timeFmt\n" else "RUPERT  $timeFmt\n"
            val full   = android.text.SpannableStringBuilder()
            full.append(prefix, android.text.style.ForegroundColorSpan(0xFF555555.toInt()), android.text.Spannable.SPAN_EXCLUSIVE_EXCLUSIVE)
            full.append(msg.text)
            text = full
        }

        messagesContainer.addView(view)
        scrollView.post { scrollView.fullScroll(ScrollView.FOCUS_DOWN) }
    }

    private fun setLoading(loading: Boolean) {
        sendBtn.isEnabled = !loading
        statusView.text   = if (loading) "Thinking…" else ""
        statusView.isVisible = loading
    }

    private fun dpToPx(dp: Int): Int =
        (dp * resources.displayMetrics.density).toInt()
}
