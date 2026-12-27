package rupert.phone

import android.content.Context
import android.util.Log
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.records.BasalMetabolicRateRecord
import androidx.health.connect.client.records.BodyFatRecord
import androidx.health.connect.client.records.BodyWaterMassRecord
import androidx.health.connect.client.records.BoneMassRecord
import androidx.health.connect.client.records.LeanBodyMassRecord
import androidx.health.connect.client.records.WeightRecord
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
import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import java.util.concurrent.TimeUnit

private const val TAG = "RupertAI"

private val bodyHttpClient = OkHttpClient.Builder()
    .connectTimeout(30, TimeUnit.SECONDS)
    .readTimeout(30, TimeUnit.SECONDS)
    .build()

/** By the US locale whatever the phone's own: "81,65" with a decimal comma can't be read back as a number. */
internal fun rounded(value: Double, places: Int): Double = String.format(Locale.US, "%.${places}f", value).toDouble()

class BodySyncWorker(
    context: Context,
    params: WorkerParameters
) : CoroutineWorker(context, params) {
    override suspend fun doWork() = runBodySync(applicationContext).toWorkerResult()
}

suspend fun runBodySync(context: Context): SyncOutcome = withContext(Dispatchers.IO) {
    val status = HealthConnectClient.getSdkStatus(context)
    if (status != HealthConnectClient.SDK_AVAILABLE) {
        Log.w(TAG, "Health Connect not available (status=$status) — skipping body sync")
        return@withContext SyncOutcome.Skipped("HC unavailable (status=$status)")
    }

    try {
        Log.i(TAG, "Starting Health Connect body sync")
        val client = HealthConnectClient.getOrCreate(context)
        val end   = Instant.now()
        val start = end.minusSeconds(30L * 24 * 60 * 60)
        val zone  = ZoneId.systemDefault()

        val weightRecords = readWeightRecords(client, start, end)
        val fatRecords    = readBodyFatRecords(client, start, end)

        // Probe body composition (bone, lean, water, BMR) — log only, not POSTed yet.
        // Once we confirm the scale provides these, we'll wire them through.
        probeBodyComposition(client, start, end)

        if (weightRecords.isEmpty()) {
            Log.i(TAG, "No weight records in Health Connect")
            return@withContext SyncOutcome.Skipped("no weight records")
        }

        val byDate = weightRecords.groupBy { it.time.atZone(zone).toLocalDate() }
        val fatByDate = fatRecords.groupBy { it.time.atZone(zone).toLocalDate() }

        val payload = JSONArray()
        byDate.forEach { (date, records) ->
            val latest   = records.maxBy { it.time }
            val weightKg = latest.weight.inKilograms
            val weightLb = weightKg * 2.20462

            val entry = JSONObject().apply {
                put("source",    "healthconnect")
                put("date",      date.toString())
                put("weight_kg", rounded(weightKg, 2))
                put("weight_lb", rounded(weightLb, 1))
            }
            fatByDate[date]?.maxByOrNull { it.time }?.let { fatRecord ->
                entry.put("body_fat", rounded(fatRecord.percentage.value, 1))
            }
            payload.put(entry)
        }

        if (payload.length() == 0) return@withContext SyncOutcome.Skipped("no readings to post")

        postBodyData(payload)
        val detail = "${payload.length()} reading(s)"
        Log.i(TAG, "Posted $detail to Rupert")
        SyncOutcome.Success(detail)
    } catch (e: Exception) {
        Log.e(TAG, "Body sync failed: ${e.message}", e)
        SyncOutcome.Failed(e.message ?: e.javaClass.simpleName)
    }
}

private suspend fun readWeightRecords(
    client: HealthConnectClient,
    start: Instant,
    end: Instant
): List<WeightRecord> {
    return try {
        client.readRecords(
            ReadRecordsRequest(
                recordType      = WeightRecord::class,
                timeRangeFilter = TimeRangeFilter.between(start, end),
            )
        ).records
    } catch (e: Exception) {
        Log.w(TAG, "Failed to read weight records: ${e.message}")
        emptyList()
    }
}

private suspend fun probeBodyComposition(client: HealthConnectClient, start: Instant, end: Instant) {
    probeBoneMass(client, start, end)
    probeLeanBodyMass(client, start, end)
    probeBodyWaterMass(client, start, end)
    probeBmr(client, start, end)
}

private suspend fun probeBoneMass(client: HealthConnectClient, start: Instant, end: Instant) {
    try {
        val records = client.readRecords(
            ReadRecordsRequest(BoneMassRecord::class, TimeRangeFilter.between(start, end))
        ).records
        val latest = records.maxByOrNull { it.time }
        Log.i(TAG, "BodyProbe: BoneMass = ${records.size} record(s)" +
            (latest?.let { ", latest=${"%.2f".format(it.mass.inKilograms)} kg @ ${it.time}" } ?: ""))
    } catch (e: Exception) {
        Log.w(TAG, "BodyProbe: BoneMass read failed — ${e.message}")
    }
}

private suspend fun probeLeanBodyMass(client: HealthConnectClient, start: Instant, end: Instant) {
    try {
        val records = client.readRecords(
            ReadRecordsRequest(LeanBodyMassRecord::class, TimeRangeFilter.between(start, end))
        ).records
        val latest = records.maxByOrNull { it.time }
        Log.i(TAG, "BodyProbe: LeanBodyMass = ${records.size} record(s)" +
            (latest?.let { ", latest=${"%.2f".format(it.mass.inKilograms)} kg @ ${it.time}" } ?: ""))
    } catch (e: Exception) {
        Log.w(TAG, "BodyProbe: LeanBodyMass read failed — ${e.message}")
    }
}

private suspend fun probeBodyWaterMass(client: HealthConnectClient, start: Instant, end: Instant) {
    try {
        val records = client.readRecords(
            ReadRecordsRequest(BodyWaterMassRecord::class, TimeRangeFilter.between(start, end))
        ).records
        val latest = records.maxByOrNull { it.time }
        Log.i(TAG, "BodyProbe: BodyWaterMass = ${records.size} record(s)" +
            (latest?.let { ", latest=${"%.2f".format(it.mass.inKilograms)} kg @ ${it.time}" } ?: ""))
    } catch (e: Exception) {
        Log.w(TAG, "BodyProbe: BodyWaterMass read failed — ${e.message}")
    }
}

private suspend fun probeBmr(client: HealthConnectClient, start: Instant, end: Instant) {
    try {
        val records = client.readRecords(
            ReadRecordsRequest(BasalMetabolicRateRecord::class, TimeRangeFilter.between(start, end))
        ).records
        val latest = records.maxByOrNull { it.time }
        Log.i(TAG, "BodyProbe: BasalMetabolicRate = ${records.size} record(s)" +
            (latest?.let { ", latest=${"%.0f".format(it.basalMetabolicRate.inKilocaloriesPerDay)} kcal/day @ ${it.time}" } ?: ""))
    } catch (e: Exception) {
        Log.w(TAG, "BodyProbe: BasalMetabolicRate read failed — ${e.message}")
    }
}

private suspend fun readBodyFatRecords(
    client: HealthConnectClient,
    start: Instant,
    end: Instant
): List<BodyFatRecord> {
    return try {
        client.readRecords(
            ReadRecordsRequest(
                recordType      = BodyFatRecord::class,
                timeRangeFilter = TimeRangeFilter.between(start, end),
            )
        ).records
    } catch (e: Exception) {
        Log.w(TAG, "Failed to read body fat records: ${e.message}")
        emptyList()
    }
}

private fun postBodyData(payload: JSONArray) {
    val request = Request.Builder()
        .url(Config.INGEST_BODY_URL)
        .post(payload.toString().toRequestBody("application/json".toMediaType()))
        .header("Authorization", "Bearer ${Config.BRIDGE_SECRET}")
        .build()

    bodyHttpClient.newCall(request).execute().use { response ->
        if (response.isSuccessful) {
            Log.i(TAG, "Body data posted: ${response.code}")
        } else {
            val body = response.body?.string()?.take(200) ?: ""
            Log.e(TAG, "Body post failed: ${response.code} — $body")
            throw RuntimeException("ingestBodyData ${response.code}: $body")
        }
    }
}
