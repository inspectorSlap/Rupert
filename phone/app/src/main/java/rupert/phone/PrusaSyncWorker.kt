package rupert.phone

import android.content.Context
import android.util.Base64
import android.util.Log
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
import java.util.concurrent.TimeUnit

private const val TAG              = "RupertAI"

private const val PREFS_NAME           = "prusa_state"
private const val KEY_LAST_STATE       = "last_printer_state"
private const val KEY_LAST_JOB_NAME    = "last_job_name"
private const val KEY_LAST_JOB_STARTED = "last_job_started_at"
private const val KEY_LAST_SEEN_MS     = "last_seen_ms"

private val PRUSA_BASIC_AUTH: String by lazy {
    "Basic " + Base64.encodeToString("${BuildConfig.PRINTER_USER}:${BuildConfig.PRINTER_PASSWORD}".toByteArray(), Base64.NO_WRAP)
}

private val prusaHttp = OkHttpClient.Builder()
    .connectTimeout(10, TimeUnit.SECONDS)
    .readTimeout(15, TimeUnit.SECONDS)
    .build()

class PrusaSyncWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {
    companion object {
        const val WORK_NAME = "PrusaSync"
    }
    override suspend fun doWork() = runPrusaSync(applicationContext).toWorkerResult()
}

suspend fun runPrusaSync(context: Context): SyncOutcome = withContext(Dispatchers.IO) {
    if (PRUSA_NAME.isEmpty()) return@withContext SyncOutcome.Skipped("no printer in the settings")
    try {
        Log.i(TAG, "PrusaSync: starting")
        val found = findPrinter(context)
        if (found == null) {
            Log.i(TAG, "PrusaSync: no printer named $PRUSA_NAME on this network — skipping")
            return@withContext SyncOutcome.Skipped("printer not found on the network")
        }
        val printer = Printer(prusaBaseUrl(found.port), prusaHttp.newBuilder().dns(PrusaDns(found.address)).build())
        Log.i(TAG, "PrusaSync: found $PRUSA_NAME at ${found.address.hostAddress}:${found.port}")
        val printerState = fetchPrinterState(printer)
        val currentJob   = fetchCurrentJob(printer)

        if (printerState == null && currentJob == null) {
            Log.w(TAG, "PrusaSync: $PRUSA_NAME found but did not answer")
            return@withContext SyncOutcome.Failed("printer found at ${found.address.hostAddress} but did not answer")
        }

        val prefs     = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val lastState = prefs.getString(KEY_LAST_STATE, null)
        val nowMs     = System.currentTimeMillis()

        val completedJob: JSONObject? = if (
            lastState?.uppercase()?.contains("PRINT") == true &&
            printerState != null &&
            !printerState.uppercase().contains("PRINT")
        ) {
            val lastJobName    = prefs.getString(KEY_LAST_JOB_NAME, null)
            val lastStartedAt  = prefs.getLong(KEY_LAST_JOB_STARTED, 0L)
            val lastSeenMs     = prefs.getLong(KEY_LAST_SEEN_MS, 0L)
            val durationSecs   = if (lastStartedAt > 0) ((nowMs - lastStartedAt) / 1000).toInt() else 0

            Log.i(TAG, "PrusaSync: print completed — $lastJobName (${durationSecs}s)")

            if (lastJobName != null) {
                JSONObject().apply {
                    put("fileName",     lastJobName)
                    put("state",        "FINISHED")
                    put("finishedAt",   java.time.Instant.ofEpochMilli(lastSeenMs).toString())
                    put("durationSecs", durationSecs)
                }
            } else null
        } else null

        val jobName = currentJob?.optString("fileName")?.ifBlank { null }
        val edit = prefs.edit()
        if (printerState != null) edit.putString(KEY_LAST_STATE, printerState)
        if (jobName != null) {
            val prevName = prefs.getString(KEY_LAST_JOB_NAME, null)
            if (prevName != jobName) {
                edit.putString(KEY_LAST_JOB_NAME, jobName)
                edit.putLong(KEY_LAST_JOB_STARTED, nowMs)
            }
        } else if (completedJob != null) {
            edit.remove(KEY_LAST_JOB_NAME)
            edit.remove(KEY_LAST_JOB_STARTED)
        }
        edit.putLong(KEY_LAST_SEEN_MS, nowMs)
        edit.apply()

        postToRupertLife(printerState, currentJob, completedJob)
        val detail = "state=$printerState, completed=${completedJob != null}"
        Log.i(TAG, "PrusaSync: done ($detail)")
        SyncOutcome.Success(detail)
    } catch (e: Exception) {
        Log.e(TAG, "PrusaSync failed: ${e.message}", e)
        SyncOutcome.Failed(e.message ?: e.javaClass.simpleName)
    }
}

/** The printer as found this run: its base URL (by name) and a client that resolves that name. */
private class Printer(val baseUrl: String, val http: OkHttpClient)

private fun prusaGet(printer: Printer, path: String): JSONObject? {
    val req = Request.Builder()
        .url("${printer.baseUrl}$path")
        .header("X-Api-Key", BuildConfig.PRINTER_PASSWORD)
        .header("Authorization", PRUSA_BASIC_AUTH)
        .header("Accept", "application/json")
        .build()
    return try {
        printer.http.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) {
                Log.w(TAG, "PrusaLink $path → ${resp.code}")
                return null
            }
            val body = resp.body?.string() ?: return null
            JSONObject(body)
        }
    } catch (e: Exception) {
        Log.w(TAG, "PrusaLink $path failed: ${e.message}")
        null
    }
}

private fun fetchPrinterState(printer: Printer): String? {
    val status = prusaGet(printer, "/api/v1/status") ?: return null
    return status.optJSONObject("printer")?.optString("state")?.ifBlank { null }
}

private fun fetchCurrentJob(printer: Printer): JSONObject? {
    val resp = prusaGet(printer, "/api/job") ?: return null
    val job  = resp.optJSONObject("job") ?: return null

    val file = job.optJSONObject("file")
    val name = file?.optString("display")?.ifBlank { null }
        ?: file?.optString("name")?.ifBlank { null }

    val progress = resp.optJSONObject("progress")
    return JSONObject().apply {
        put("fileName",      name ?: "unknown")
        put("state",         resp.optString("state"))
        put("progress",      progress?.optDouble("completion", 0.0) ?: 0.0)
        put("timeElapsed",   progress?.optInt("printTime", 0) ?: 0)
        put("timeRemaining", progress?.optInt("printTimeLeft", 0) ?: 0)
    }
}

private fun postToRupertLife(printerState: String?, currentJob: JSONObject?, completedJob: JSONObject?) {
    val recentJobs = JSONArray()
    completedJob?.let { recentJobs.put(it) }

    val payload = JSONObject().apply {
        printerState?.let { put("printerState", it) }
        currentJob?.let   { put("currentJob", it) }
        put("recentJobs", recentJobs)
    }

    val req = Request.Builder()
        .url(Config.INGEST_PRUSA_URL)
        .post(payload.toString().toRequestBody("application/json".toMediaType()))
        .header("Authorization", "Bearer ${Config.BRIDGE_SECRET}")
        .build()

    prusaHttp.newCall(req).execute().use { resp ->
        val body = resp.body?.string()?.take(200) ?: ""
        if (resp.isSuccessful) {
            Log.i(TAG, "PrusaSync posted: ${resp.code} $body")
        } else {
            Log.e(TAG, "PrusaSync post failed: ${resp.code} — $body")
            throw RuntimeException("ingestPrusa returned ${resp.code}")
        }
    }
}
