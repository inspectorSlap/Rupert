package rupert.phone

import android.content.Context
import android.util.Log
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.records.HeartRateVariabilityRmssdRecord
import androidx.health.connect.client.records.RestingHeartRateRecord
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.TimeUnit

private const val BACKFILL_TAG = "RupertAI"
private const val BACKFILL_DAYS = 90L
private const val BATCH_DAYS    = 30

private val backfillHttpClient = OkHttpClient.Builder()
    .connectTimeout(60, TimeUnit.SECONDS)
    .readTimeout(60, TimeUnit.SECONDS)
    .build()

class HealthBackfillWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {

    override suspend fun doWork() = runHealthBackfill(applicationContext)

    companion object {
        private const val WORK_NAME = "rupert-health-backfill"
        const val PREFS_FILE = "rupert_backfill"
        const val PREFS_KEY  = "health_backfill_completed_v1"

        fun scheduleIfNeeded(context: Context) {
            val prefs = context.getSharedPreferences(PREFS_FILE, Context.MODE_PRIVATE)
            if (prefs.getBoolean(PREFS_KEY, false)) return

            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()

            WorkManager.getInstance(context).enqueueUniqueWork(
                WORK_NAME,
                ExistingWorkPolicy.KEEP,
                OneTimeWorkRequestBuilder<HealthBackfillWorker>()
                    .setConstraints(constraints)
                    .build()
            )
            Log.i(BACKFILL_TAG, "Health backfill scheduled (90-day HRV + RHR import)")
        }
    }
}

private suspend fun runHealthBackfill(context: Context): androidx.work.ListenableWorker.Result =
    withContext(Dispatchers.IO) {
        try {
            val status = HealthConnectClient.getSdkStatus(context)
            if (status != HealthConnectClient.SDK_AVAILABLE) {
                Log.w(BACKFILL_TAG, "Backfill skipped: Health Connect not available")
                return@withContext SyncOutcome.Skipped("Health Connect unavailable").toWorkerResult()
            }

            val client    = HealthConnectClient.getOrCreate(context)
            val zone      = ZoneId.systemDefault()
            val endDate   = LocalDate.now()
            val startDate = endDate.minusDays(BACKFILL_DAYS)
            val start     = startDate.atStartOfDay(zone).toInstant()
            val end       = endDate.plusDays(1).atStartOfDay(zone).toInstant()

            Log.i(BACKFILL_TAG, "Backfill reading $startDate → $endDate")

            val hrvRecords = try {
                client.readRecords(
                    ReadRecordsRequest(HeartRateVariabilityRmssdRecord::class, TimeRangeFilter.between(start, end))
                ).records
            } catch (e: Exception) {
                Log.w(BACKFILL_TAG, "Backfill HRV read failed: ${e.message}")
                emptyList()
            }
            Log.i(BACKFILL_TAG, "Backfill: ${hrvRecords.size} HRV readings")

            val rhrRecords = try {
                client.readRecords(
                    ReadRecordsRequest(RestingHeartRateRecord::class, TimeRangeFilter.between(start, end))
                ).records
            } catch (e: Exception) {
                Log.w(BACKFILL_TAG, "Backfill RHR read failed: ${e.message}")
                emptyList()
            }
            Log.i(BACKFILL_TAG, "Backfill: ${rhrRecords.size} RHR readings")

            // Group HRV by local date
            val hrvByDate = hrvRecords
                .groupBy { r -> r.time.atZone(zone).toLocalDate() }
                .mapValues { (_, rs) ->
                    rs.map { r ->
                        JSONObject().apply {
                            put("timestamp", r.time.toString())
                            put("rmssd",     r.heartRateVariabilityMillis)
                        }
                    }
                }

            // Group RHR by local date — keep latest reading per day
            val rhrByDate = rhrRecords
                .groupBy { r -> r.time.atZone(zone).toLocalDate() }
                .mapValues { (_, rs) -> rs.maxByOrNull { it.time }?.beatsPerMinute?.toInt() }

            val allDates = (hrvByDate.keys + rhrByDate.keys).toSortedSet().toList()
            Log.i(BACKFILL_TAG, "Backfill: ${allDates.size} dates with data")

            if (allDates.isEmpty()) {
                Log.i(BACKFILL_TAG, "Backfill: no data found — marking complete")
                markDone(context)
                return@withContext SyncOutcome.Skipped("no data").toWorkerResult()
            }

            // Post in batches of BATCH_DAYS days
            var totalHrv = 0
            var totalRhr = 0
            for (batch in allDates.chunked(BATCH_DAYS)) {
                val records = JSONArray()
                for (date in batch) {
                    val dayObj = JSONObject().apply {
                        put("date", date.toString())
                        val hrv = hrvByDate[date]
                        if (!hrv.isNullOrEmpty()) {
                            val arr = JSONArray()
                            hrv.forEach { arr.put(it) }
                            put("hrv", arr)
                            totalHrv += hrv.size
                        }
                        val rhr = rhrByDate[date]
                        if (rhr != null) {
                            put("restingHeartRate", rhr)
                            totalRhr++
                        }
                    }
                    records.put(dayObj)
                }

                val payload = JSONObject().apply { put("records", records) }
                val request = Request.Builder()
                    .url(Config.BACKFILL_HEALTH_URL)
                    .post(payload.toString().toRequestBody("application/json".toMediaType()))
                    .header("Authorization", "Bearer ${Config.BRIDGE_SECRET}")
                    .build()

                backfillHttpClient.newCall(request).execute().use { response ->
                    val body = response.body?.string()?.take(300) ?: ""
                    if (!response.isSuccessful) {
                        Log.e(BACKFILL_TAG, "Backfill batch failed: ${response.code} $body")
                        throw RuntimeException("backfillHealth ${response.code}: $body")
                    }
                    Log.i(BACKFILL_TAG, "Backfill batch: ${batch.first()} → ${batch.last()} → ${response.code} $body")
                }
            }

            Log.i(BACKFILL_TAG, "Backfill complete: $totalHrv HRV, $totalRhr RHR across ${allDates.size} days")
            markDone(context)
            SyncOutcome.Success("hrv=$totalHrv rhr=$totalRhr dates=${allDates.size}").toWorkerResult()
        } catch (e: Exception) {
            Log.e(BACKFILL_TAG, "Backfill failed: ${e.message}", e)
            SyncOutcome.Failed(e.message ?: e.javaClass.simpleName).toWorkerResult()
        }
    }

private fun markDone(context: Context) {
    context.getSharedPreferences(HealthBackfillWorker.PREFS_FILE, Context.MODE_PRIVATE)
        .edit().putBoolean(HealthBackfillWorker.PREFS_KEY, true).apply()
}
