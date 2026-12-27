package rupert.phone

import android.content.Context
import androidx.work.WorkerParameters
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.Properties

/** What the build takes from phone/local.properties. */
class SettingsTest {
    private val settings = Properties().apply { File("../local.properties").inputStream().use(::load) }
    private fun setting(name: String) = settings.getProperty(name).orEmpty().trim()

    @Test fun `each setting reaches the app`() {
        assertEquals(setting("APP_ID"), BuildConfig.APPLICATION_ID)
        assertEquals(setting("LIFE_URL").trimEnd('/'), Config.LIFE_URL)
        assertEquals(setting("WEB_APP_URL").trimEnd('/'), Config.WEB_APP_URL)
        assertEquals(setting("ELEVENLABS_VOICE_ID"), Config.ELEVENLABS_VOICE_ID)
        assertEquals(setting("PRINTER_NAME"), PRUSA_NAME)
        assertEquals(setting("OPERATOR_NAME"), BuildConfig.OPERATOR_NAME)
        // Not compared with assertEquals, which prints both values when they differ.
        assertTrue("BRIDGE_SECRET", setting("BRIDGE_SECRET") == Config.BRIDGE_SECRET)
        assertTrue("ELEVENLABS_API_KEY", setting("ELEVENLABS_API_KEY") == Config.ELEVENLABS_API_KEY)
        assertTrue("PRINTER_PASSWORD", setting("PRINTER_PASSWORD") == BuildConfig.PRINTER_PASSWORD)
    }

    @Test fun `every address is one of Life's`() {
        for (url in listOf(Config.INGEST_URL, Config.BACKFILL_HEALTH_URL, Config.INGEST_BODY_URL, Config.INGEST_PRUSA_URL,
            Config.BRAIN_INSIGHTS_URL, Config.NOTIFICATION_LOG_URL, Config.PENDING_BOOKINGS_URL, Config.BRIDGE_CHAT_URL,
            Config.CONFIRM_BOOKING_URL, Config.TICK_NOW_URL)) assertTrue(url, url.startsWith("https://") && url.startsWith(Config.LIFE_URL + "/"))
    }

    @Test fun `the example lists every setting the build reads, and nothing else`() {
        val example = Properties().apply { File("../local.properties.example").inputStream().use(::load) }
        val build = File("build.gradle.kts").readText()
        val read = Regex("\"([A-Z]+(?:_[A-Z]+)+)\"").findAll(build).map { it.groupValues[1] }.toSet()
        assertEquals(read, example.stringPropertyNames())
    }

    @Test fun `the greeting uses your name, or none`() {
        assertEquals("Hi Sam, how can I help you?", Config.greeting("Sam"))
        assertEquals("Hi, how can I help you?", Config.greeting(""))
    }

    @Test fun `messages between the app's own parts carry its id`() {
        for (action in listOf(BookingActionReceiver.ACTION_CONFIRM, BookingActionReceiver.ACTION_CANCEL, RupertAutoMessagingReceiver.ACTION_REPLY,
            RupertAutoMessagingReceiver.ACTION_PLAY_ALERT, GeofenceReceiver.ACTION, ActivityTransitionReceiver.ACTION)) {
            assertEquals(BuildConfig.APPLICATION_ID, action.substringBeforeLast('.'))
        }
    }

    @Test fun `a job scheduled under another code package finds its worker`() {
        for (name in listOf("HealthSyncWorker", "BodySyncWorker", "PrusaSyncWorker", "SyncCoordinatorWorker", "LocationHeartbeatWorker",
            "MotionPollerWorker", "HealthBackfillWorker")) {
            val worker = MovedWorkers.find("com.example.older.$name")!!
            assertEquals("rupert.phone.$name", worker.name)
            // WorkManager builds it with these two.
            worker.getDeclaredConstructor(Context::class.java, WorkerParameters::class.java)
        }
        assertNull(MovedWorkers.find("androidx.work.impl.workers.ConstraintTrackingWorker"))
    }

    @Test fun `git ignores the settings, signing keys and Samsung's library`() {
        val ignored = File("../.gitignore").readLines()
        for (line in listOf("local.properties", "google-services.json", "*.jks", "*.keystore", "*.apk", "app/libs/")) assertTrue(line, line in ignored)
        assertFalse(ignored.any { it.startsWith("!") })
    }
}
