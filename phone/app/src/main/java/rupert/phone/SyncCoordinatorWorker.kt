package rupert.phone

import android.content.Context
import android.content.pm.ServiceInfo
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.work.CoroutineWorker
import androidx.work.ForegroundInfo
import androidx.work.WorkerParameters
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeout

/**
 * Runs every data source in parallel, then makes a single completion report to
 * Life, which waits for it in `requestFullDataRefresh`.
 *
 * Triggered by FCM `{type:"sync"}` and by the periodic schedules during normal
 * operation.
 */
class SyncCoordinatorWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {

    companion object {
        private const val TAG              = "RupertAI"
        const val WORK_NAME                = "rupert-sync-coordinator"
        private const val RETRY_ATTEMPTS   = 2
        private const val RETRY_DELAY_MS   = 2_000L
        private const val NOTIF_ID         = 8801
        // A hung call must never freeze the coordinator: no sync would run after it, the wake would never
        // fire, and the stuck foreground service would crash the app on open. Each source and the
        // completion report are bounded.
        private const val SOURCE_TIMEOUT_MS = 3 * 60_000L
        private const val WRITE_TIMEOUT_MS  = 60_000L
    }

    override suspend fun getForegroundInfo(): ForegroundInfo {
        RupertFirebaseMessagingService.createNotificationChannel(applicationContext)
        val notification = NotificationCompat.Builder(applicationContext, RupertFirebaseMessagingService.CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle("Rupert")
            .setContentText("Syncing data…")
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ForegroundInfo(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            ForegroundInfo(NOTIF_ID, notification)
        }
    }

    override suspend fun doWork(): Result = coroutineScope {
        setForeground(getForegroundInfo())
        Log.i(TAG, "SyncCoordinator: starting fan-out")
        val ctx = applicationContext

        // Location is event-driven (LocationTracker state machine) — not synced here.
        val deferred = mapOf(
            "health" to async { syncWithRetry("health") { runHealthSync(ctx) } },
            "body"   to async { syncWithRetry("body")   { runBodySync(ctx) } },
            "prusa"  to async { syncWithRetry("prusa")  { runPrusaSync(ctx) } },
        )
        val results = deferred.mapValues { (_, def) -> def.await() }

        val sources = results.mapValues { (_, outcome) -> outcome.toReport() }
        val anyError = results.any { it.value is SyncOutcome.Failed }

        try {
            withTimeout(WRITE_TIMEOUT_MS) { completeSync(sources, anyError) }
            Log.i(TAG, "SyncCoordinator: told Life the sync finished — ${summary(results)}")
        } catch (e: Exception) {
            Log.e(TAG, "SyncCoordinator: failed to tell Life the sync finished: ${e.message}", e)
            return@coroutineScope Result.retry()
        }

        // Per-source failures are surfaced in the report but don't fail the worker —
        // the server can decide what to do with partial completion.
        Result.success()
    }

    private suspend fun syncWithRetry(label: String, block: suspend () -> SyncOutcome): SyncOutcome {
        var last: SyncOutcome = SyncOutcome.Failed("not attempted")
        repeat(RETRY_ATTEMPTS) { i ->
            val attempt = i + 1
            val result = try {
                withTimeout(SOURCE_TIMEOUT_MS) { block() }
            } catch (e: TimeoutCancellationException) {
                Log.e(TAG, "SyncCoordinator: $label attempt $attempt timed out after ${SOURCE_TIMEOUT_MS / 1000}s")
                SyncOutcome.Failed("timed out after ${SOURCE_TIMEOUT_MS / 1000}s")
            } catch (e: Exception) {
                Log.e(TAG, "SyncCoordinator: $label attempt $attempt threw — ${e.message}", e)
                SyncOutcome.Failed(e.message ?: e.javaClass.simpleName)
            }
            // Success or intentional skip — done.
            if (result !is SyncOutcome.Failed) return result
            last = result
            if (attempt < RETRY_ATTEMPTS) {
                Log.w(TAG, "SyncCoordinator: $label attempt $attempt failed — ${result.error}; retrying in ${RETRY_DELAY_MS}ms")
                delay(RETRY_DELAY_MS)
            }
        }
        return last
    }

    private fun summary(results: Map<String, SyncOutcome>): String =
        results.entries.joinToString(", ") { (k, v) ->
            "$k=" + when (v) {
                is SyncOutcome.Success -> "ok"
                is SyncOutcome.Skipped -> "skipped"
                is SyncOutcome.Failed  -> "error"
            }
        }
}
