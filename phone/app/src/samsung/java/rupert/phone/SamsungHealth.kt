package rupert.phone

// Everything that needs Samsung's library. Built only when it is in app/libs; otherwise src/withoutSamsung stands in.

import android.app.Activity
import android.content.Context
import android.util.Log
import com.samsung.android.sdk.health.data.HealthDataService
import com.samsung.android.sdk.health.data.data.entries.SleepSession
import com.samsung.android.sdk.health.data.permission.AccessType
import com.samsung.android.sdk.health.data.permission.Permission
import com.samsung.android.sdk.health.data.request.DataType
import com.samsung.android.sdk.health.data.request.DataTypes
import com.samsung.android.sdk.health.data.request.LocalTimeFilter
import org.json.JSONArray
import org.json.JSONObject
import java.time.Duration
import java.time.LocalDate
import java.time.ZoneId

private const val TAG = "RupertAI"

private val samsungPermissions = setOf(
    Permission.of(DataTypes.SLEEP,      AccessType.READ),
    Permission.of(DataTypes.HEART_RATE, AccessType.READ),
)

suspend fun askForSamsungHealth(activity: Activity) {
    try {
        val store      = HealthDataService.getStore(activity)
        val granted    = store.getGrantedPermissions(samsungPermissions)
        val notGranted = samsungPermissions - granted

        if (notGranted.isNotEmpty()) {
            store.requestPermissions(notGranted, activity)
        }

        val nowGranted = store.getGrantedPermissions(samsungPermissions)
        if (!nowGranted.containsAll(samsungPermissions)) {
            Log.w(TAG, "Samsung Health permissions incomplete")
        }
    } catch (e: Exception) {
        Log.e(TAG, "Samsung Health permission check failed: ${e.message}", e)
    }
}

suspend fun tryReadSamsungSleepWindow(
    context: Context,
    windowStart: java.time.LocalDateTime,
    windowEnd: java.time.LocalDateTime,
    diag: JSONObject? = null,
): List<Pair<JSONObject, LocalDate>> {
    return try {
        val store  = HealthDataService.getStore(context)
        val filter = LocalTimeFilter.of(windowStart, windowEnd)
        val req    = DataTypes.SLEEP.readDataRequestBuilder.setLocalTimeFilter(filter).build()
        val points = store.readData(req).dataList
        Log.i(TAG, "Samsung sleep: ${points.size} point(s) in window $windowStart → $windowEnd")
        diag?.put("samsungSleepPoints", points.size)
        if (points.isEmpty()) {
            Log.w(TAG, "Samsung sleep: 0 points — SDK returned empty for window")
            return emptyList()
        }

        // Iterate ALL points — each point is a separate sleep record in Samsung Health
        points.mapNotNull { point ->
            val sessions = point.getValue(DataType.SleepType.SESSIONS) ?: emptyList<SleepSession>()
            val score    = point.getValue(DataType.SleepType.SLEEP_SCORE)
            val duration = point.getValue(DataType.SleepType.DURATION)

            if (sessions.isNotEmpty()) {
                // Legacy / stage-fragment format: session objects carry start/end/stages
                val session = sessions.maxByOrNull { it.endTime.toEpochMilli() } ?: return@mapNotNull null

                val totalMin: Long = duration?.toMinutes()
                    ?: session.duration?.toMinutes()
                    ?: Duration.between(session.startTime, session.endTime).toMinutes()

                // Skip very short records (< 20 min) — stage fragments, not full sessions
                if (totalMin < 20) {
                    Log.d(TAG, "Samsung sleep: skipping short fragment (${totalMin}m) ${session.startTime} → ${session.endTime}")
                    return@mapNotNull null
                }

                val stagesArr = JSONArray()
                session.stages?.forEach { stage ->
                    // Samsung SDK uses LIGHT/DEEP; backend schema expects LIGHT_SLEEP/DEEP_SLEEP
                    val typeName = when (stage.stage.name) {
                        "AWAKE" -> "AWAKE"
                        "LIGHT" -> "LIGHT_SLEEP"
                        "DEEP"  -> "DEEP_SLEEP"
                        "REM"   -> "REM"
                        else    -> return@forEach  // skip UNDEFINED / future types
                    }
                    stagesArr.put(JSONObject().apply {
                        put("type",            typeName)
                        put("startTime",       stage.startTime.toString())
                        put("endTime",         stage.endTime.toString())
                        put("durationMinutes", Duration.between(stage.startTime, stage.endTime).toMinutes())
                    })
                }

                val sleepJson = JSONObject().apply {
                    put("startTime",            session.startTime.toString())
                    put("endTime",              session.endTime.toString())
                    put("totalDurationMinutes", totalMin)
                    score?.toInt()?.let { put("sleepScore", it) }
                    put("stages",              stagesArr)
                }
                val sessionDate = session.endTime.atZone(ZoneId.systemDefault()).toLocalDate()
                Log.i(TAG, "Samsung sleep: ${session.startTime} → ${session.endTime}, date=$sessionDate, min=$totalMin")
                Pair(sleepJson, sessionDate)

            } else {
                // Newer SDK format: no SESSIONS entries — times live on the data point itself
                val startInst = point.startTime ?: return@mapNotNull null
                val endInst   = point.endTime   ?: return@mapNotNull null
                val totalMin  = duration?.toMinutes()
                    ?: Duration.between(startInst, endInst).toMinutes()

                // Skip very short records (< 20 min) — these are wake-phase fragments
                if (totalMin < 20) {
                    Log.d(TAG, "Samsung sleep (point): skipping short fragment (${totalMin}m) $startInst → $endInst")
                    return@mapNotNull null
                }

                val sleepJson = JSONObject().apply {
                    put("startTime",            startInst.toString())
                    put("endTime",              endInst.toString())
                    put("totalDurationMinutes", totalMin)
                    score?.toInt()?.let { put("sleepScore", it) }
                    put("stages",              JSONArray())
                }
                val sessionDate = endInst.atZone(ZoneId.systemDefault()).toLocalDate()
                Log.i(TAG, "Samsung sleep (point-based): $startInst → $endInst, date=$sessionDate, min=$totalMin")
                Pair(sleepJson, sessionDate)
            }
        }
    } catch (e: Exception) {
        val msg = "${e.javaClass.simpleName}: ${e.message}"
        Log.w(TAG, "Samsung Health sleep unavailable: $msg")
        diag?.put("samsungSleepError", msg)
        // Error code 2000 = permission not granted for this attribute.
        // Signal the backend so it can push a re-authorization reminder.
        if (msg.contains("2000") || (msg.contains("AuthorizationException") && !msg.contains("2003"))) {
            diag?.put("samsungSleepNeedsAuth", true)
        }
        emptyList()
    }
}

// Read full-day HR from Samsung SDK and return the average of the 10th–40th percentile
// range as a resting HR estimate.  Taking the raw minimum captures the sleep trough
// rather than resting HR; the bottom quartile average is a standard wearable
// approximation that is far more stable.
suspend fun readSamsungRhr(context: Context, date: LocalDate): Int? {
    return try {
        val store  = HealthDataService.getStore(context)
        val filter = LocalTimeFilter.of(date.atStartOfDay(), date.plusDays(1).atStartOfDay())
        val req    = DataTypes.HEART_RATE.readDataRequestBuilder.setLocalTimeFilter(filter).build()
        val hrs    = store.readData(req).dataList
            .mapNotNull { point -> point.getValue(DataType.HeartRateType.HEART_RATE)?.toFloat() }
            .sorted()
        if (hrs.isEmpty()) return null

        val lo = (hrs.size * 0.10).toInt()
        val hi = (hrs.size * 0.40).toInt().coerceAtMost(hrs.size - 1)
        val window = hrs.subList(lo, hi + 1)
        val rhr = window.average().toInt()
        Log.i(TAG, "Samsung RHR: p10=$lo p40=$hi window=${window.size} samples → $rhr bpm")
        rhr
    } catch (e: Exception) {
        Log.w(TAG, "Samsung RHR read failed: ${e.message}")
        null
    }
}
