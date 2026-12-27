package rupert.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import java.util.Locale
import android.support.v4.media.MediaBrowserCompat
import android.support.v4.media.MediaDescriptionCompat
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.media.MediaBrowserServiceCompat
import androidx.media.utils.MediaConstants
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

class RupertMediaBrowserService : MediaBrowserServiceCompat() {

    companion object {
        private const val TAG              = "RupertAuto"
        private const val MEDIA_ROOT_ID   = "root"
        const val CAT_INSIGHTS            = "cat_brain_insights"
        const val CAT_DIRECTOR            = "cat_director"
        const val ITEM_TALK               = "item_talk"
        const val ACTION_PLAY_ALERT       = BuildConfig.APPLICATION_ID + ".PLAY_ALERT"
        const val ACTION_CHAT_REPLY       = BuildConfig.APPLICATION_ID + ".CHAT_REPLY"
        const val ACTION_START_CHAT       = BuildConfig.APPLICATION_ID + ".START_CHAT"
        const val EXTRA_ALERT_TITLE       = "alert_title"
        const val EXTRA_ALERT_TEXT        = "alert_text"
        const val EXTRA_REPLY_TEXT        = "reply_text"
        private const val FOREGROUND_ID   = 2001
        private const val NOTIF_CHAT_ID   = 2002
        private const val CHANNEL_PLAYING = "rupert_auto_playing"
        private const val CHANNEL_CHAT    = "rupert_auto_chat"
    }

    private lateinit var session: MediaSessionCompat
    private val player = MediaPlayer()
    private val scope  = CoroutineScope(Dispatchers.Main + SupervisorJob())

    private val audioManager: AudioManager by lazy { getSystemService(AUDIO_SERVICE) as AudioManager }
    private var audioFocusRequest: AudioFocusRequest? = null

    // Tracks whether MediaPlayer has finished prepare() and whether audio focus was granted.
    // Playback only starts when BOTH are true — avoids silence when the car's audio channel
    // is still switching over from another app.
    private var playerPrepared  = false
    private var focusGranted    = false

    // Set to true after Rupert finishes speaking. The standard ▶ Play button is repurposed
    // in this state to open the voice-reply prompt instead of resuming audio.
    // This gives you a single, obvious affordance: "Tap ▶ to ask a question."
    private var awaitingReply   = false

    // Holds the current response preview string so the AUDIOFOCUS_GAIN delayed-start
    // path can update the media card subtitle without needing a closure capture.
    private var currentCardSubtitle = "Rupert"

    // Live speech recognizer — created on ▶ tap, destroyed after result/error/stop.
    private var speechRecognizer: SpeechRecognizer? = null

    private data class CachedItem(val title: String, val text: String)
    private val itemCache = mutableMapOf<String, CachedItem>()

    // ── Lifecycle ─────────────────────────────────────────────────────────────

    override fun onCreate() {
        super.onCreate()
        createPlayingChannel()
        createChatChannel()

        session = MediaSessionCompat(this, "RupertAuto").also { s ->
            // FLAG_HANDLES_MEDIA_BUTTONS / FLAG_HANDLES_TRANSPORT_CONTROLS were
            // deprecated in API 33 — MediaBrowserServiceCompat sets them automatically.
            s.setCallback(SessionCallback())
            s.setPlaybackState(
                PlaybackStateCompat.Builder()
                    .setActions(
                        PlaybackStateCompat.ACTION_PLAY or
                        PlaybackStateCompat.ACTION_PLAY_FROM_MEDIA_ID or
                        PlaybackStateCompat.ACTION_PAUSE or
                        PlaybackStateCompat.ACTION_STOP
                    )
                    .setState(PlaybackStateCompat.STATE_NONE, 0, 1f)
                    .build()
            )
            s.isActive = true
        }
        sessionToken = session.sessionToken

        // USAGE_ASSISTANT matches the focus request below — must be consistent for
        // correct audio routing on the car head unit.
        player.setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ASSISTANT)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build()
        )
    }

    override fun onDestroy() {
        CarConversation.forgetTemporary()
        speechRecognizer?.destroy()
        speechRecognizer = null
        session.release()
        player.release()
        super.onDestroy()
    }

    // Receives ACTION_PLAY_ALERT and ACTION_CHAT_REPLY intents
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_PLAY_ALERT -> {
                val title = intent.getStringExtra(EXTRA_ALERT_TITLE) ?: "Priority Alert"
                val text  = intent.getStringExtra(EXTRA_ALERT_TEXT)  ?: return START_NOT_STICKY
                playText(title, text)
            }
            ACTION_CHAT_REPLY -> {
                val replyText = intent.getStringExtra(EXTRA_REPLY_TEXT) ?: return START_NOT_STICKY
                scope.launch { handleChatReply(replyText) }
            }
            ACTION_START_CHAT -> {
                scope.launch { initiateChatSession() }
            }
        }
        return START_NOT_STICKY
    }

    // ── MediaBrowserServiceCompat ─────────────────────────────────────────────

    override fun onGetRoot(
        clientPackageName: String,
        clientUid: Int,
        rootHints: Bundle?
    ): BrowserRoot {
        val extras = Bundle().apply {
            // Tell Auto to render browse nodes as a vertical list, not a grid
            putInt(MediaConstants.DESCRIPTION_EXTRAS_KEY_CONTENT_STYLE_BROWSABLE,
                   MediaConstants.DESCRIPTION_EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM)
            putInt(MediaConstants.DESCRIPTION_EXTRAS_KEY_CONTENT_STYLE_PLAYABLE,
                   MediaConstants.DESCRIPTION_EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM)
        }
        return BrowserRoot(MEDIA_ROOT_ID, extras)
    }

    override fun onLoadChildren(
        parentId: String,
        result: Result<MutableList<MediaBrowserCompat.MediaItem>>
    ) {
        result.detach()
        scope.launch {
            val items: MutableList<MediaBrowserCompat.MediaItem> = when (parentId) {
                MEDIA_ROOT_ID -> buildRootCategories()
                CAT_INSIGHTS  -> fetchInsights()
                CAT_DIRECTOR  -> fetchDirectorMessages()
                // Android Auto requests EXTRA_RECENT — return the single most recent insight
                // so the media card shows it without requiring the user to browse in first.
                BrowserRoot.EXTRA_RECENT -> fetchInsights().take(1).toMutableList()
                else          -> mutableListOf()
            }
            result.sendResult(items)
        }
    }

    private fun buildRootCategories(): MutableList<MediaBrowserCompat.MediaItem> = mutableListOf(
        MediaBrowserCompat.MediaItem(
            MediaDescriptionCompat.Builder()
                .setMediaId(ITEM_TALK)
                .setTitle("Talk to Rupert")
                .setSubtitle("Start a conversation")
                .build(),
            MediaBrowserCompat.MediaItem.FLAG_PLAYABLE
        ),
        MediaBrowserCompat.MediaItem(
            MediaDescriptionCompat.Builder()
                .setMediaId(CAT_INSIGHTS)
                .setTitle("Brain Insights")
                .setSubtitle("Latest analysis from Rupert")
                .build(),
            MediaBrowserCompat.MediaItem.FLAG_BROWSABLE
        ),
        MediaBrowserCompat.MediaItem(
            MediaDescriptionCompat.Builder()
                .setMediaId(CAT_DIRECTOR)
                .setTitle("Director Messages")
                .setSubtitle("Recent alerts and updates")
                .build(),
            MediaBrowserCompat.MediaItem.FLAG_BROWSABLE
        )
    )

    private suspend fun fetchInsights(): MutableList<MediaBrowserCompat.MediaItem> =
        withContext(Dispatchers.IO) {
            try {
                val conn = (URL(Config.BRAIN_INSIGHTS_URL).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 10_000
                    readTimeout    = 20_000
                    setRequestProperty("Authorization", "Bearer ${Config.BRIDGE_SECRET}")
                }
                val json = JSONObject(conn.inputStream.bufferedReader().readText())
                val arr  = json.optJSONArray("insights") ?: return@withContext mutableListOf()

                val items = mutableListOf<MediaBrowserCompat.MediaItem>()
                for (i in 0 until minOf(arr.length(), 10)) {
                    val obj   = arr.optJSONObject(i) ?: continue
                    val id    = "insight_$i"
                    val title = obj.optString("title", "Insight ${i + 1}")
                    val text  = obj.optString("message", "")
                    itemCache[id] = CachedItem(title, text)
                    items.add(
                        MediaBrowserCompat.MediaItem(
                            MediaDescriptionCompat.Builder()
                                .setMediaId(id)
                                .setTitle(title)
                                .setSubtitle(text.take(80))
                                .build(),
                            MediaBrowserCompat.MediaItem.FLAG_PLAYABLE
                        )
                    )
                }
                items
            } catch (e: Exception) {
                Log.e(TAG, "fetchInsights: ${e.message}")
                mutableListOf()
            }
        }

    private suspend fun fetchDirectorMessages(): MutableList<MediaBrowserCompat.MediaItem> =
        withContext(Dispatchers.IO) {
            try {
                val conn = (URL(Config.NOTIFICATION_LOG_URL).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 10_000
                    readTimeout    = 20_000
                    setRequestProperty("Authorization", "Bearer ${Config.BRIDGE_SECRET}")
                }
                val json = JSONObject(conn.inputStream.bufferedReader().readText())
                val arr  = json.optJSONArray("items") ?: return@withContext mutableListOf()

                val items = mutableListOf<MediaBrowserCompat.MediaItem>()
                for (i in 0 until minOf(arr.length(), 10)) {
                    val obj   = arr.optJSONObject(i) ?: continue
                    val id    = "director_$i"
                    val title = obj.optString("channel", "Message ${i + 1}").uppercase()
                    val text  = obj.optString("content", "")
                    itemCache[id] = CachedItem(title, text)
                    items.add(
                        MediaBrowserCompat.MediaItem(
                            MediaDescriptionCompat.Builder()
                                .setMediaId(id)
                                .setTitle(title)
                                .setSubtitle(text.take(80))
                                .build(),
                            MediaBrowserCompat.MediaItem.FLAG_PLAYABLE
                        )
                    )
                }
                items
            } catch (e: Exception) {
                Log.e(TAG, "fetchDirectorMessages: ${e.message}")
                mutableListOf()
            }
        }

    // ── Playback ──────────────────────────────────────────────────────────────

    fun playText(title: String, text: String) {
        scope.launch {
            setPlaybackState(PlaybackStateCompat.STATE_BUFFERING)
            updateNowPlaying(title, "Generating audio…")
            synthesizeAndPlay(text, preview(text))
        }
    }

    private inner class SessionCallback : MediaSessionCompat.Callback() {
        override fun onPlayFromMediaId(mediaId: String?, extras: Bundle?) {
            when (mediaId) {
                ITEM_TALK -> {
                    scope.launch { initiateChatSession() }
                }
                else -> {
                    val item = itemCache[mediaId] ?: run {
                        Log.w(TAG, "No cached item for $mediaId")
                        return
                    }
                    scope.launch {
                        setPlaybackState(PlaybackStateCompat.STATE_BUFFERING)
                        updateNowPlaying(item.title, "Generating audio…")
                        synthesizeAndPlay(item.text, preview(item.text))
                    }
                }
            }
        }

        override fun onPause() {
            if (player.isPlaying) {
                player.pause()
                setPlaybackState(PlaybackStateCompat.STATE_PAUSED)
            }
        }

        override fun onPlay() {
            // After Rupert finishes speaking, ▶ directly opens the microphone via
            // SpeechRecognizer — no notification needed, no Android Auto announcement
            // required. The service stays foreground (microphone type) so the mic
            // is available on Android 12+.
            if (awaitingReply) {
                startListening()
                return
            }
            if (!player.isPlaying) {
                player.start()
                setPlaybackState(PlaybackStateCompat.STATE_PLAYING)
            }
        }

        override fun onStop() {
            speechRecognizer?.stopListening()
            speechRecognizer?.destroy()
            speechRecognizer = null
            player.stop()
            playerPrepared = false
            focusGranted   = false
            awaitingReply  = false
            abandonAudioFocus()
            setPlaybackState(PlaybackStateCompat.STATE_STOPPED)
            stopForeground(STOP_FOREGROUND_REMOVE)
        }
    }

    // ── Chat ──────────────────────────────────────────────────────────────────

    private suspend fun initiateChatSession() {
        awaitingReply = false
        speechRecognizer?.destroy()
        speechRecognizer = null
        CarConversation.clear(this)
        ChatScreen.notifyUpdate()
        setPlaybackState(PlaybackStateCompat.STATE_BUFFERING)

        // Skip the full briefing — you are driving and just want to ask a question.
        // A simple greeting plays immediately (no API call, no latency) then ▶ opens the mic.
        val greeting = Config.greeting()
        updateNowPlaying("Rupert", greeting)
        synthesizeAndPlay(greeting, greeting)
    }

    private suspend fun handleChatReply(userText: String) {
        awaitingReply = false
        speechRecognizer?.destroy()
        speechRecognizer = null

        // Read history BEFORE appending the current turn — the current message is
        // sent separately as the `message` parameter in callBridgeChat. Appending
        // it first would duplicate it in the API call (two back-to-back user turns),
        // confusing the LLM. The PWA does the same with slice(..., -1).
        val history = CarConversation.forRequest(this)
        CarConversation.asking = userText
        ChatScreen.notifyUpdate()

        // Echo your message back on the media card — confirms your voice was captured
        // and gives you a chance to see exactly what was transcribed before Rupert responds.
        setPlaybackState(PlaybackStateCompat.STATE_BUFFERING)
        updateNowPlaying("You: \"${preview(userText, 45)}\"", "Got it — Rupert is thinking…")

        val answer = callBridgeChat(userText, history)
        // Stored now that Life has said whether it may be. A temporary turn holds client data: it is spoken, and
        // sent back with the next question, but never stored on the phone or left in a notification.
        if (answer?.second != true) CarConversation.appendTurn(this, "user", userText)
        CarConversation.asking = null
        if (answer != null) {
            val (response, temporary) = answer
            if (temporary) CarConversation.rememberTemporarily(userText, response)
            else CarConversation.appendTurn(this, "assistant", response)
            ChatScreen.notifyUpdate()
            if (!temporary) postConversationNotification(response)
            updateNowPlaying("Rupert", preview(response))
            synthesizeAndPlay(response, preview(response))
        } else {
            val errMsg = "Sorry, I couldn't reach the server right now."
            updateNowPlaying("Connection failed", "Try again")
            postConversationNotification(errMsg)
            synthesizeAndPlay(errMsg, errMsg)
        }
    }

    /** Rupert's answer, and whether the turn is temporary. Null if Life couldn't be reached. */
    private suspend fun callBridgeChat(message: String, history: JSONArray): Pair<String, Boolean>? =
        withContext(Dispatchers.IO) {
            try {
                val body = JSONObject().apply {
                    put("message", message)
                    put("history", history)
                    put("context", "android_auto")
                }.toString()

                val conn = (URL(Config.BRIDGE_CHAT_URL).openConnection() as HttpURLConnection).apply {
                    requestMethod  = "POST"
                    doOutput       = true
                    connectTimeout = 10_000
                    readTimeout    = 90_000
                    setRequestProperty("Content-Type",  "application/json")
                    setRequestProperty("Authorization", "Bearer ${Config.BRIDGE_SECRET}")
                }
                OutputStreamWriter(conn.outputStream).use { it.write(body) }

                if (conn.responseCode != 200) {
                    Log.e(TAG, "bridgeChat HTTP ${conn.responseCode}")
                    return@withContext null
                }

                val json = JSONObject(conn.inputStream.bufferedReader().readText())
                json.optString("text").takeIf { it.isNotBlank() }?.let { it to json.optBoolean("transient") }
            } catch (e: Exception) {
                Log.e(TAG, "callBridgeChat: ${e.message}")
                null
            }
        }

    private fun postConversationNotification(rupertReply: String) {
        val replyIntent = Intent(this, RupertAutoMessagingReceiver::class.java).apply {
            action = RupertAutoMessagingReceiver.ACTION_REPLY
        }
        val replyPendingIntent = PendingIntent.getBroadcast(
            this, NOTIF_CHAT_ID, replyIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        )

        val remoteInput = RemoteInput.Builder(RupertAutoMessagingReceiver.KEY_REPLY)
            .setLabel("Reply to Rupert…")
            .build()

        // Use MessagingStyle instead of the deprecated CarExtender.UnreadConversation.
        // The deprecated API crashes some cars' screens. MessagingStyle
        // is the modern standard recognized by Android Auto for voice-replyable chat
        // notifications.
        val rupertPerson = Person.Builder()
            .setName("Rupert")
            .build()

        val replyAction = NotificationCompat.Action.Builder(
            android.R.drawable.ic_menu_send, "Reply", replyPendingIntent
        )
            .addRemoteInput(remoteInput)
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
            .setShowsUserInterface(false)
            .build()

        val notif = NotificationCompat.Builder(this, CHANNEL_CHAT)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle("Rupert")
            .setContentText(rupertReply.take(120))
            .setStyle(
                NotificationCompat.MessagingStyle(rupertPerson)
                    .addMessage(rupertReply, System.currentTimeMillis(), rupertPerson)
            )
            .addAction(replyAction)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setShowWhen(true)
            .build()

        val mgr = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        mgr.notify(NOTIF_CHAT_ID, notif)
    }

    // ── Audio focus ───────────────────────────────────────────────────────────

    /**
     * Requests AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE — tells all other audio (music,
     * navigation, notifications) to stop completely while Rupert speaks.
     *
     * Key design:
     * - setAcceptsDelayedFocusGain(true): if the car is still switching audio channels,
     *   we wait for the AUDIOFOCUS_GAIN callback before actually starting the player
     *   (instead of calling mp.start() when the channel isn't open yet → silence).
     * - setWillPauseWhenDucked(true): forces other apps to PAUSE, not duck (lower volume).
     * - On AUDIOFOCUS_GAIN: start playback if player is prepared but not yet playing
     *   (handles the delayed-grant path).
     */
    private fun requestAudioFocus() {
        val attrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ASSISTANT)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()

        val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
            .setAudioAttributes(attrs)
            .setAcceptsDelayedFocusGain(true)
            .setWillPauseWhenDucked(true)
            .setOnAudioFocusChangeListener { change ->
                when (change) {
                    AudioManager.AUDIOFOCUS_GAIN -> {
                        // Delayed focus was finally granted — start player if it's ready.
                        focusGranted = true
                        if (playerPrepared && !player.isPlaying) {
                            startForeground(FOREGROUND_ID, buildPlayingNotification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
                            player.start()
                            setPlaybackState(PlaybackStateCompat.STATE_PLAYING)
                            updateNowPlaying("Rupert", currentCardSubtitle)
                        }
                    }
                    AudioManager.AUDIOFOCUS_LOSS,
                    AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
                        if (player.isPlaying) {
                            player.pause()
                            setPlaybackState(PlaybackStateCompat.STATE_PAUSED)
                        }
                    }
                }
            }
            .build()

        audioFocusRequest = req
        val result = audioManager.requestAudioFocus(req)
        focusGranted = (result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED)
        // If AUDIOFOCUS_REQUEST_DELAYED, focusGranted stays false until the callback fires.
        Log.d(TAG, "requestAudioFocus result=$result focusGranted=$focusGranted")
    }

    private fun abandonAudioFocus() {
        audioFocusRequest?.let {
            audioManager.abandonAudioFocusRequest(it)
            audioFocusRequest = null
        }
        focusGranted  = false
        playerPrepared = false
    }

    // ── Foreground / TTS ─────────────────────────────────────────────────────

    private fun setPlaybackState(state: Int) {
        session.setPlaybackState(
            PlaybackStateCompat.Builder()
                .setActions(
                    PlaybackStateCompat.ACTION_PLAY or
                    PlaybackStateCompat.ACTION_PLAY_FROM_MEDIA_ID or
                    PlaybackStateCompat.ACTION_PAUSE or
                    PlaybackStateCompat.ACTION_STOP
                )
                .setState(state, 0, 1f)
                .build()
        )
    }

    /**
     * Sets playback state to STOPPED and raises [awaitingReply]. The standard ▶ Play
     * button stays active — its label in the metadata is updated to "Tap ▶ to ask a
     * question" so you have one obvious affordance. Removing the ic_menu_send custom
     * action eliminates the confusing "two play-looking buttons" problem.
     */
    private fun setPlaybackStateAwaitingReply() {
        awaitingReply = true
        session.setPlaybackState(
            PlaybackStateCompat.Builder()
                .setActions(
                    PlaybackStateCompat.ACTION_PLAY or
                    PlaybackStateCompat.ACTION_PLAY_FROM_MEDIA_ID or
                    PlaybackStateCompat.ACTION_STOP
                )
                .setState(PlaybackStateCompat.STATE_STOPPED, 0, 1f)
                .build()
        )
    }

    /**
     * Opens the microphone via SpeechRecognizer directly — no notification or Android Auto
     * announcement step required. Called when you tap ▶ in the awaiting-reply state.
     *
     * Requires RECORD_AUDIO + foreground service type "microphone" (both declared in manifest).
     * Falls back to the notification-based path if recognition is unavailable.
     */
    private fun startListening() {
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            Log.e(TAG, "SpeechRecognizer not available — falling back to notification")
            awaitingReply = true
            postReplyPromptNotification()
            return
        }

        awaitingReply = false
        speechRecognizer?.destroy()
        speechRecognizer = SpeechRecognizer.createSpeechRecognizer(this)

        speechRecognizer?.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {
                Log.d(TAG, "SpeechRecognizer: ready")
                updateNowPlaying("Listening…", "Speak now — silence ends input automatically")
            }
            override fun onBeginningOfSpeech() {
                Log.d(TAG, "SpeechRecognizer: speech started")
                updateNowPlaying("Listening…", "Got it — keep going…")
            }
            override fun onEndOfSpeech() {
                Log.d(TAG, "SpeechRecognizer: end of speech")
                updateNowPlaying("Processing…", "Sending to Rupert")
            }
            override fun onResults(results: Bundle?) {
                val text = results
                    ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    ?.firstOrNull()
                Log.i(TAG, "SpeechRecognizer result: \"$text\"")
                if (!text.isNullOrBlank()) {
                    scope.launch { handleChatReply(text) }
                } else {
                    awaitingReply = true
                    updateNowPlaying("Tap ▶ to try again", "Didn't catch that")
                }
            }
            override fun onError(error: Int) {
                val msg = when (error) {
                    SpeechRecognizer.ERROR_NO_MATCH       -> "Didn't catch that"
                    SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "No speech detected"
                    SpeechRecognizer.ERROR_NETWORK,
                    SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "Network error"
                    SpeechRecognizer.ERROR_AUDIO          -> "Microphone error"
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Mic permission needed"
                    else -> "Error $error"
                }
                Log.e(TAG, "SpeechRecognizer error: $msg")
                awaitingReply = true
                updateNowPlaying("Tap ▶ to try again", msg)
            }
            override fun onRmsChanged(rmsdB: Float)             {}
            override fun onBufferReceived(buffer: ByteArray?)   {}
            override fun onPartialResults(partial: Bundle?)     {}
            override fun onEvent(type: Int, params: Bundle?)    {}
        })

        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL,  RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE,        Locale.getDefault())
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS,     1)
            // 1.5 s silence = done; 2 s max without speech = timeout
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS,          1500L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1000L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS,                    500L)
        }
        speechRecognizer?.startListening(intent)
        updateNowPlaying("Opening mic…", "One moment")
        Log.d(TAG, "SpeechRecognizer: startListening called")
    }

    /**
     * Posts the MessagingStyle notification with the reply input open.
     * Called when you tap the "Reply" custom action — Android Auto immediately
     * prompts for voice input.
     */
    private fun postReplyPromptNotification() {
        val replyIntent = Intent(this, RupertAutoMessagingReceiver::class.java).apply {
            action = RupertAutoMessagingReceiver.ACTION_REPLY
        }
        val replyPi = PendingIntent.getBroadcast(
            this, NOTIF_CHAT_ID, replyIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        )
        val remoteInput = RemoteInput.Builder(RupertAutoMessagingReceiver.KEY_REPLY)
            .setLabel("Ask Rupert anything…")
            .build()
        val replyAction = NotificationCompat.Action.Builder(
            android.R.drawable.ic_menu_send, "Reply", replyPi
        )
            .addRemoteInput(remoteInput)
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
            .setShowsUserInterface(false)
            .build()

        val rupertPerson = Person.Builder().setName("Rupert").build()
        val notif = NotificationCompat.Builder(this, CHANNEL_CHAT)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle("Rupert is listening")
            .setContentText("Speak your question — silence ends input automatically")
            .setStyle(
                NotificationCompat.MessagingStyle(rupertPerson)
                    .addMessage(
                        "Speak your question — silence ends input automatically",
                        System.currentTimeMillis(), rupertPerson
                    )
            )
            .addAction(replyAction)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setShowWhen(false)
            .build()

        val mgr = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        mgr.notify(NOTIF_CHAT_ID, notif)

        // Also update the media card so you see "Listening…" even if the
        // notification shade isn't open — both surfaces now confirm the same state.
        updateNowPlaying("Listening…", "Speak now — silence ends input automatically")
    }

    /**
     * Updates the Android Auto media card.
     * [title]    — large text (primary line): current action / what Rupert is saying
     * [subtitle] — small text (Artist line): context / instructions
     *
     * Callers should set both so there is always a clear status at a glance.
     */
    private fun updateNowPlaying(title: String, subtitle: String = "Rupert") {
        session.setMetadata(
            MediaMetadataCompat.Builder()
                .putString(MediaMetadataCompat.METADATA_KEY_TITLE,  title)
                .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, subtitle)
                .putString(MediaMetadataCompat.METADATA_KEY_ALBUM,  "RupertAuto")
                .build()
        )
    }

    /** Truncates [text] to [max] chars and appends "…" if clipped. */
    private fun preview(text: String, max: Int = 55): String =
        if (text.length > max) text.take(max) + "…" else text

    /**
     * Synthesises [text] via ElevenLabs and plays it through the car's audio channel.
     * [cardSubtitle] is shown on the media card Artist line while audio is downloading
     * and playing — pass a short preview of the response so you can read along.
     */
    private suspend fun synthesizeAndPlay(text: String, cardSubtitle: String = "Rupert") = withContext(Dispatchers.IO) {
        try {
            val conn = (URL("${Config.ELEVENLABS_URL}/${Config.ELEVENLABS_VOICE_ID}").openConnection()
                as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput      = true
                connectTimeout = 10_000
                readTimeout    = 30_000
                setRequestProperty("xi-api-key",    Config.ELEVENLABS_API_KEY)
                setRequestProperty("Content-Type",  "application/json")
                setRequestProperty("Accept",        "audio/mpeg")
            }

            val body = JSONObject().apply {
                put("text", text)
                put("model_id", "eleven_turbo_v2_5")
                put("voice_settings", JSONObject().apply {
                    put("stability",        0.5)
                    put("similarity_boost", 0.75)
                })
            }.toString()

            OutputStreamWriter(conn.outputStream).use { it.write(body) }

            if (conn.responseCode != 200) {
                Log.e(TAG, "ElevenLabs HTTP ${conn.responseCode}")
                withContext(Dispatchers.Main) { setPlaybackState(PlaybackStateCompat.STATE_ERROR) }
                return@withContext
            }

            val audioFile = File(cacheDir, "rupert_tts.mp3")
            audioFile.outputStream().use { conn.inputStream.copyTo(it) }

            withContext(Dispatchers.Main) {
                try {
                    playerPrepared      = false
                    focusGranted        = false
                    currentCardSubtitle = cardSubtitle

                    // Request focus first — this tells music to stop.
                    // focusGranted is set synchronously if granted immediately, or
                    // will be set in the AUDIOFOCUS_GAIN callback if delayed.
                    requestAudioFocus()

                    player.reset()
                    player.setDataSource(audioFile.absolutePath)

                    player.setOnPreparedListener { mp ->
                        playerPrepared = true
                        if (focusGranted) {
                            // Focus was already granted by the time prepare finished — start now.
                            startForeground(FOREGROUND_ID, buildPlayingNotification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
                            mp.start()
                            setPlaybackState(PlaybackStateCompat.STATE_PLAYING)
                            // Confirm playback started — subtitle shows the response text
                            // so you can read along even if audio is quiet.
                            updateNowPlaying("Rupert", cardSubtitle)
                        }
                        // else: focus is still pending (DELAYED) — the AUDIOFOCUS_GAIN
                        // listener will start playback once the channel opens.
                    }

                    player.setOnCompletionListener {
                        playerPrepared = false
                        abandonAudioFocus()   // releases music to resume

                        // Stay foreground with microphone type so Android 12+ allows
                        // SpeechRecognizer when you tap ▶. Swap the notification
                        // to a "ready to listen" state instead of removing it.
                        startForeground(FOREGROUND_ID, buildListeningNotification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)

                        setPlaybackStateAwaitingReply()
                        updateNowPlaying("Tap ▶ to ask a question", "Silence ends input automatically")
                    }

                    player.prepareAsync()
                } catch (e: Exception) {
                    Log.e(TAG, "MediaPlayer: ${e.message}")
                    setPlaybackState(PlaybackStateCompat.STATE_ERROR)
                    abandonAudioFocus()
                }
            }
        } catch (e: Exception) {
            Log.e(TAG, "synthesizeAndPlay: ${e.message}")
            withContext(Dispatchers.Main) { setPlaybackState(PlaybackStateCompat.STATE_ERROR) }
        }
    }

    // ── Notifications / Channels ─────────────────────────────────────────────

    private fun createPlayingChannel() {
        val mgr = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        if (mgr.getNotificationChannel(CHANNEL_PLAYING) == null) {
            mgr.createNotificationChannel(
                NotificationChannel(CHANNEL_PLAYING, "Rupert Playing", NotificationManager.IMPORTANCE_LOW)
            )
        }
    }

    private fun createChatChannel() {
        val mgr = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        // IMPORTANCE_HIGH is required: Android Auto only auto-announces MessagingStyle
        // notifications and offers voice-reply if the channel is high-importance.
        // At DEFAULT, the notification enters the shade silently and you never see it.
        // These notifications are only posted while the media service is active (car sessions),
        // so the phone won't buzz during normal use.
        // Force-recreate if existing channel has wrong importance.
        val existing = mgr.getNotificationChannel(CHANNEL_CHAT)
        if (existing != null && existing.importance < NotificationManager.IMPORTANCE_HIGH) {
            mgr.deleteNotificationChannel(CHANNEL_CHAT)
        }
        if (mgr.getNotificationChannel(CHANNEL_CHAT) == null) {
            mgr.createNotificationChannel(
                NotificationChannel(CHANNEL_CHAT, "Rupert Chat", NotificationManager.IMPORTANCE_HIGH).apply {
                    enableVibration(false)   // no buzz on phone; AA handles audio cue in car
                    setShowBadge(false)
                }
            )
        }
    }

    private fun buildPlayingNotification(): Notification =
        NotificationCompat.Builder(this, CHANNEL_PLAYING)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle("Rupert")
            .setContentText("Playing…")
            .setOngoing(true)
            .build()

    /** Foreground notification shown while waiting for you to tap ▶ and speak. */
    private fun buildListeningNotification(): Notification =
        NotificationCompat.Builder(this, CHANNEL_PLAYING)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle("Rupert")
            .setContentText("Tap ▶ on the media card to ask a question")
            .setOngoing(true)
            .build()
}
