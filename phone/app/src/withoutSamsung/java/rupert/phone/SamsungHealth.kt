package rupert.phone

// Stands in for src/samsung when Samsung's library isn't in app/libs. The app then does what it does when Samsung Health
// refuses it: everything comes from Health Connect.

import android.app.Activity
import android.content.Context
import org.json.JSONObject
import java.time.LocalDate
import java.time.LocalDateTime

@Suppress("UNUSED_PARAMETER", "RedundantSuspendModifier")
suspend fun askForSamsungHealth(activity: Activity) {}

@Suppress("UNUSED_PARAMETER", "RedundantSuspendModifier")
suspend fun tryReadSamsungSleepWindow(
    context: Context, windowStart: LocalDateTime, windowEnd: LocalDateTime, diag: JSONObject? = null,
): List<Pair<JSONObject, LocalDate>> {
    diag?.put("samsungSleepError", "built without Samsung's library")
    return emptyList()
}

@Suppress("UNUSED_PARAMETER", "RedundantSuspendModifier")
suspend fun readSamsungRhr(context: Context, date: LocalDate): Int? = null
