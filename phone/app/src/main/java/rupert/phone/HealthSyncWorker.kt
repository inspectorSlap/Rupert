package rupert.phone

import android.content.Context
import android.util.Log
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.HeartRateVariabilityRmssdRecord
import androidx.health.connect.client.records.RestingHeartRateRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.TimeUnit

private const val TAG = "RupertAI"

private const val HC_STAGE_AWAKE = 1
private const val HC_STAGE_LIGHT = 4
private const val HC_STAGE_DEEP  = 5
private const val HC_STAGE_REM   = 6

private val httpClient = OkHttpClient.Builder()
    .connectTimeout(30, TimeUnit.SECONDS)
    .readTimeout(30, TimeUnit.SECONDS)
    .build()

class HealthSyncWorker(
    context: Context,
    params: WorkerParameters
) : CoroutineWorker(context, params) {
    override suspend fun doWork() = runHealthSync(applicationContext).toWorkerResult()
}

suspend fun runHealthSync(context: Context): SyncOutcome = withContext(Dispatchers.IO) {
    try {
        Log.i(TAG, "Starting health sync")
        val windowStart = LocalDate.now().minusDays(1).atTime(12, 0)
        val windowEnd   = java.time.LocalDateTime.now()

        val diag = JSONObject()
        diag.put("hcBackgroundRead", HcBackground.status(context))

        // Collect ALL sleep sessions in the window — not just the latest one
        val samsungSessions = tryReadSamsungSleepWindow(context, windowStart, windowEnd, diag)
        diag.put("samsungSleepFound", samsungSessions.isNotEmpty())

        val hcSessions = if (samsungSessions.isEmpty()) readHcSleepWindow(context, windowStart, windowEnd) else emptyList()
        diag.put("hcSleepFound", hcSessions.isNotEmpty())
        diag.put("windowStart", windowStart.toString())
        diag.put("windowEnd",   windowEnd.toString())

        val allSleepSessions = samsungSessions.ifEmpty { hcSessions }

        // Use the longest session as the anchor for daily metrics
        val primary = allSleepSessions.maxByOrNull { (json, _) ->
            json.optLong("totalDurationMinutes", 0)
        }
        val sessionDate    = primary?.second ?: LocalDate.now()
        val sleepStartInst = primary?.first?.optString("startTime")
            ?.let { runCatching { Instant.parse(it) }.getOrNull() }
        val sleepEndInst   = primary?.first?.optString("endTime")
            ?.let { runCatching { Instant.parse(it) }.getOrNull() }

        var dailyJson = readHcDailyForDate(context, sessionDate, sleepStartInst, sleepEndInst, diag)

        if (dailyJson?.has("restingHeartRate") != true) {
            val samsungRhr = readSamsungRhr(context, sessionDate)
            if (samsungRhr != null) {
                if (dailyJson == null) dailyJson = JSONObject()
                dailyJson.put("restingHeartRate", samsungRhr)
                Log.i(TAG, "RHR from Samsung HR percentile estimate: $samsungRhr bpm")
            }
        }

        val hcSteps = readHcSteps(context, sessionDate)
        diag.put("hcSteps", hcSteps)
        if (hcSteps > 0) {
            if (dailyJson == null) dailyJson = JSONObject()
            if (!dailyJson.has("steps")) dailyJson.put("steps", hcSteps)
            Log.i(TAG, "HC steps for $sessionDate: $hcSteps")
        }

        // Every step record in the window by source app — Life's wake rule counts ONLY the phone's
        // pedometer: walking with the phone is awake, while a ring counts steps in the night too.
        val zone        = ZoneId.systemDefault()
        val stepRecords = readHcStepRecords(context, windowStart.atZone(zone).toInstant(), Instant.now(), diag)

        val hrv = readHcHrvForDate(context, sessionDate, diag)

        if (allSleepSessions.isEmpty() && dailyJson == null) {
            Log.i(TAG, "Health sync: no new data")
            postToRupertLife(null, null, sessionDate.toString(), diag, hrv, stepRecords)
            return@withContext SyncOutcome.Skipped("no new data")
        }

        // Post each sleep session separately — cloud side aggregates them per sessionDate
        for ((sleepJson, sleepDate) in allSleepSessions) {
            Log.i(TAG, "Posting sleep: ${sleepJson.optString("startTime")} → ${sleepJson.optString("endTime")}, date=$sleepDate")
            postToRupertLife(sleepJson, null, sleepDate.toString(), null)
        }
        // Post daily metrics (and diagnostics) once under the primary session date
        postToRupertLife(null, dailyJson, sessionDate.toString(), diag, hrv, stepRecords)

        val detail = "sleep=${allSleepSessions.size} session(s), daily=${dailyJson != null}, date=$sessionDate"
        Log.i(TAG, "Health sync complete ($detail)")
        SyncOutcome.Success(detail)
    } catch (e: Exception) {
        Log.e(TAG, "Health sync failed: ${e.message}", e)
        SyncOutcome.Failed(e.message ?: e.javaClass.simpleName)
    }
}

// ── Health Connect — rolling window ───────────────────────────────────────

private suspend fun readHcSleepWindow(
    context: Context,
    windowStart: java.time.LocalDateTime,
    windowEnd: java.time.LocalDateTime,
): List<Pair<JSONObject, LocalDate>> {
    val status = HealthConnectClient.getSdkStatus(context)
    if (status != HealthConnectClient.SDK_AVAILABLE) return emptyList()

    return try {
        val client = HealthConnectClient.getOrCreate(context)
        val zone   = ZoneId.systemDefault()
        val start  = windowStart.atZone(zone).toInstant()
        val end    = windowEnd.atZone(zone).toInstant()

        val response = client.readRecords(
            ReadRecordsRequest(SleepSessionRecord::class, TimeRangeFilter.between(start, end))
        )

        // Return ALL records — not just the one with the latest end time
        response.records.map { session ->
            val totalMin  = Duration.between(session.startTime, session.endTime).toMinutes()
            val stagesArr = JSONArray()
            session.stages.forEach { stage ->
                val typeName = when (stage.stage) {
                    HC_STAGE_AWAKE -> "AWAKE"
                    HC_STAGE_LIGHT -> "LIGHT_SLEEP"
                    HC_STAGE_DEEP  -> "DEEP_SLEEP"
                    HC_STAGE_REM   -> "REM"
                    else           -> return@forEach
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
                put("sleepScore",           0)
                put("stages",              stagesArr)
            }
            val sessionDate = session.endTime.atZone(zone).toLocalDate()
            Log.i(TAG, "HC sleep: ${session.startTime} → ${session.endTime}, date=$sessionDate")
            Pair(sleepJson, sessionDate)
        }
    } catch (e: Exception) {
        Log.w(TAG, "HC sleep read failed: ${e.message}")
        emptyList()
    }
}

private suspend fun readHcDailyForDate(
    context: Context,
    date: LocalDate,
    sleepStart: Instant? = null,
    sleepEnd: Instant? = null,
    diag: JSONObject? = null,
): JSONObject? {
    val status = HealthConnectClient.getSdkStatus(context)
    if (status != HealthConnectClient.SDK_AVAILABLE) return null
    return try {
        val client = HealthConnectClient.getOrCreate(context)
        val zone  = ZoneId.systemDefault()
        val start = date.atStartOfDay(zone).toInstant()
        val end   = date.plusDays(1).atStartOfDay(zone).toInstant()

        val daily = JSONObject()

        // RestingHeartRateRecord — Samsung Health's validated RHR. Isolated try so a
        // permission or API exception here doesn't abort the HeartRateRecord fallback.
        try {
            val rhrResp = client.readRecords(
                ReadRecordsRequest(RestingHeartRateRecord::class, TimeRangeFilter.between(start, end))
            )
            diag?.put("hcRhrRecords", rhrResp.records.size)
            val rhr = rhrResp.records.maxByOrNull { it.time }
            if (rhr != null) {
                daily.put("restingHeartRate", rhr.beatsPerMinute.toInt())
                Log.i(TAG, "RHR from RestingHeartRateRecord: ${rhr.beatsPerMinute} bpm")
            }
        } catch (e: Exception) {
            diag?.put("hcRhrError", e.javaClass.simpleName + ": " + e.message?.take(80))
            Log.w(TAG, "RestingHeartRateRecord read failed: ${e.message}")
        }

        // Fallback: full-day HeartRateRecord p10-p40 percentile average.
        if (!daily.has("restingHeartRate")) {
            try {
                val hrResp = client.readRecords(
                    ReadRecordsRequest(HeartRateRecord::class, TimeRangeFilter.between(start, end))
                )
                val hrs = hrResp.records.flatMap { it.samples }
                    .map { it.beatsPerMinute.toFloat() }
                    .sorted()
                diag?.put("hcHrSamples", hrs.size)
                if (hrs.isNotEmpty()) {
                    val lo = (hrs.size * 0.10).toInt()
                    val hi = (hrs.size * 0.40).toInt().coerceAtMost(hrs.size - 1)
                    val window = hrs.subList(lo, hi + 1)
                    if (window.isNotEmpty()) {
                        daily.put("restingHeartRate", window.average().toInt())
                        Log.i(TAG, "HC RHR p10-p40: ${window.size}/${hrs.size} samples → ${window.average().toInt()} bpm")
                    }
                } else {
                    Log.w(TAG, "HC HeartRateRecord: 0 samples for $date")
                }
            } catch (e: Exception) {
                diag?.put("hcHrError", e.javaClass.simpleName + ": " + e.message?.take(80))
                Log.w(TAG, "HeartRateRecord read failed: ${e.message}")
            }
        }

        val steps = readHcStepsRange(client, start, end)
        if (steps > 0) daily.put("steps", steps)
        if (daily.length() > 0) daily else null
    } catch (e: Exception) {
        diag?.put("hcDailyError", e.javaClass.simpleName + ": " + e.message?.take(80))
        Log.w(TAG, "HC daily read failed: ${e.message}")
        null
    }
}

private suspend fun readHcSteps(context: Context, date: LocalDate): Long {
    val status = HealthConnectClient.getSdkStatus(context)
    if (status != HealthConnectClient.SDK_AVAILABLE) return 0
    return try {
        val client = HealthConnectClient.getOrCreate(context)
        val zone   = ZoneId.systemDefault()
        readHcStepsRange(client, date.atStartOfDay(zone).toInstant(), date.plusDays(1).atStartOfDay(zone).toInstant())
    } catch (e: Exception) {
        Log.w(TAG, "readHcSteps standalone failed: ${e.message}")
        0
    }
}

private suspend fun readHcStepsRange(client: HealthConnectClient, start: Instant, end: Instant): Long {
    return try {
        val skipped = mutableListOf<Pair<Instant, Instant>>()
        val records = readStepsRecords(client, start, end, skipped)
        if (skipped.isNotEmpty()) Log.w(TAG, "HC steps: skipped unreadable ${skippedText(skipped)}")
        // Galaxy Ring and Samsung Health phone pedometer both write StepsRecord for the
        // same window. Summing all records doubles the count. Group by data origin and
        // take the highest-reporting source — that's always the Ring.
        records
            .groupBy { it.metadata.dataOrigin.packageName }
            .values
            .maxOfOrNull { rs -> rs.sumOf { it.count } }
            ?: 0L
    } catch (e: Exception) {
        Log.w(TAG, "HC steps read failed: ${e.message}")
        0
    }
}

/** The narrowest slice a step read skips when Health Connect holds a record it can't hand back. */
private val STEP_MIN_SLICE: Duration = Duration.ofMinutes(1)

/**
 * Every StepsRecord in [start, end), all pages. A slice holding a record the client can't parse (a
 * zero-length StepsRecord) is skipped and added to [skipped], instead of failing the whole read.
 */
private suspend fun readStepsRecords(
    client: HealthConnectClient, start: Instant, end: Instant, skipped: MutableList<Pair<Instant, Instant>>,
): List<StepsRecord> = readSkippingUnreadable(start, end, STEP_MIN_SLICE, { a, b ->
    val all = mutableListOf<StepsRecord>()
    var pageToken: String? = null
    do {
        val response = client.readRecords(
            ReadRecordsRequest(
                recordType      = StepsRecord::class,
                timeRangeFilter = TimeRangeFilter.between(a, b),
                pageToken       = pageToken,
            )
        )
        all += response.records
        pageToken = response.pageToken
    } while (pageToken != null)
    all
}, { it.metadata.id }, skipped)

private fun skippedText(skipped: List<Pair<Instant, Instant>>): String = skipped.joinToString(", ") { (a, b) -> "$a/$b" }

// ── Health Connect — step records by source app (the wake rule's input) ──

private const val STEP_BUCKET_SECONDS = 300L

/**
 * Every StepsRecord in [start, end], merged into 5-minute buckets PER SOURCE APP (origin = the
 * dataOrigin package). Nothing is summed across apps: the ring and the phone stay separate, because
 * Life's wake rule counts only the phone (a ring counts steps in the night too). Each bucket keeps its
 * records' real start and end. `diag.stepsByOrigin` totals the window per app so the phone's package can
 * be confirmed from the data.
 */
private suspend fun readHcStepRecords(context: Context, start: Instant, end: Instant, diag: JSONObject?): JSONArray {
    if (HealthConnectClient.getSdkStatus(context) != HealthConnectClient.SDK_AVAILABLE) return JSONArray()
    return try {
        val client  = HealthConnectClient.getOrCreate(context)
        data class Bucket(val origin: String, var start: Instant, var end: Instant, var count: Long)
        val buckets = linkedMapOf<String, Bucket>()
        // Diagnostics: per-app steps by local hour, and how late each app writes its records (minutes from a
        // record's end to when it landed in Health Connect) — which app is the phone, and how fast it reports.
        val zone     = ZoneId.systemDefault()
        val byHour   = linkedMapOf<String, JSONObject>()
        val lagMin   = linkedMapOf<String, MutableList<Long>>()
        val skipped = mutableListOf<Pair<Instant, Instant>>()
        val records = readStepsRecords(client, start, end, skipped)
        if (skipped.isNotEmpty()) {
            diag?.put("hcStepRecordsSkipped", JSONArray(skipped.map { (a, b) -> "$a/$b" }))
            Log.w(TAG, "HC step records: skipped unreadable ${skippedText(skipped)}")
        }
        for (r in records) {
            val origin = r.metadata.dataOrigin.packageName
            val key    = origin + "|" + (r.startTime.epochSecond / STEP_BUCKET_SECONDS)
            val b      = buckets.getOrPut(key) { Bucket(origin, r.startTime, r.endTime, 0) }
            if (r.startTime < b.start) b.start = r.startTime
            if (r.endTime > b.end) b.end = r.endTime
            b.count += r.count
            val hour = r.startTime.atZone(zone).toLocalDateTime().toString().take(13)   // yyyy-MM-ddTHH
            val h = byHour.getOrPut(origin) { JSONObject() }
            h.put(hour, h.optLong(hour, 0) + r.count)
            lagMin.getOrPut(origin) { mutableListOf() }
                .add(Duration.between(r.endTime, r.metadata.lastModifiedTime).toMinutes())
        }

        val byOrigin = JSONObject()
        val arr      = JSONArray()
        buckets.values.sortedBy { it.start }.forEach { b ->
            byOrigin.put(b.origin, byOrigin.optLong(b.origin, 0) + b.count)
            arr.put(JSONObject().apply {
                put("origin", b.origin)
                put("start",  b.start.toString())
                put("end",    b.end.toString())
                put("count",  b.count)
            })
        }
        diag?.put("stepsByOrigin", byOrigin)
        diag?.put("stepsByOriginHour", JSONObject(byHour as Map<*, *>))
        diag?.put("stepWriteLagMin", JSONObject().apply {
            lagMin.forEach { (o, l) -> val s = l.sorted(); put(o, JSONObject().apply {
                put("median", s[s.size / 2]); put("max", s.last()); put("n", s.size) }) }
        })
        diag?.put("stepRecordBuckets", arr.length())
        arr
    } catch (e: Exception) {
        diag?.put("hcStepRecordsError", e.javaClass.simpleName + ": " + e.message?.take(80))
        Log.w(TAG, "HC step records read failed: ${e.message}")
        JSONArray()
    }
}

// ── Health Connect — HRV ─────────────────────────────────────────────────

private suspend fun readHcHrvForDate(
    context: Context,
    date: LocalDate,
    diag: JSONObject? = null,
): JSONArray {
    val status = HealthConnectClient.getSdkStatus(context)
    if (status != HealthConnectClient.SDK_AVAILABLE) return JSONArray()
    return try {
        val client = HealthConnectClient.getOrCreate(context)
        val zone   = ZoneId.systemDefault()
        val start  = date.atStartOfDay(zone).toInstant()
        val end    = date.plusDays(1).atStartOfDay(zone).toInstant()
        val response = client.readRecords(
            ReadRecordsRequest(HeartRateVariabilityRmssdRecord::class, TimeRangeFilter.between(start, end))
        )
        val arr = JSONArray()
        response.records.forEach { r ->
            arr.put(JSONObject().apply {
                put("timestamp", r.time.toString())
                put("rmssd",     r.heartRateVariabilityMillis)
            })
        }
        diag?.put("hcHrvSamples", response.records.size)
        if (response.records.isNotEmpty()) {
            val avg = response.records.map { it.heartRateVariabilityMillis }.average().toInt()
            Log.i(TAG, "HC HRV: ${response.records.size} readings, avg=${avg} ms")
        }
        arr
    } catch (e: Exception) {
        diag?.put("hcHrvError", e.javaClass.simpleName + ": " + e.message?.take(80))
        Log.w(TAG, "HC HRV read failed: ${e.message}")
        JSONArray()
    }
}

// ── POST to RupertLife ────────────────────────────────────────────────────

private fun postToRupertLife(
    sleep: JSONObject?,
    daily: JSONObject?,
    sessionDate: String,
    diagnostics: JSONObject? = null,
    hrv: JSONArray = JSONArray(),
    stepRecords: JSONArray = JSONArray(),
) {
    val payload = JSONObject().apply {
        put("sessionDate", sessionDate)
        put("deviceId",    deviceId())
        sleep?.let { put("sleep", it) }
        daily?.let { put("daily", it) }
        put("hrv", hrv)
        if (stepRecords.length() > 0) put("stepRecords", stepRecords)
        diagnostics?.let { put("diagnostics", it) }
    }

    val request = Request.Builder()
        .url(Config.INGEST_URL)
        .post(payload.toString().toRequestBody("application/json".toMediaType()))
        .header("Authorization", "Bearer ${Config.BRIDGE_SECRET}")
        .build()

    httpClient.newCall(request).execute().use { response ->
        val body = response.body?.string()?.take(300) ?: ""
        if (response.isSuccessful) {
            Log.i(TAG, "Sync posted: ${response.code} $body")
        } else {
            Log.e(TAG, "Sync failed: ${response.code} — $body")
            throw RuntimeException("ingestHealth ${response.code}: $body")
        }
    }
}

