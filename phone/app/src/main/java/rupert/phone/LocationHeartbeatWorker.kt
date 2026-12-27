package rupert.phone

import android.content.Context
import android.util.Log
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * Adaptive location heartbeat — the background pulse that keeps devices/primary.location
 * fresh while you are stationary, regardless of whether the app is ever opened.
 *
 * ## Architecture rule (do not bypass):
 * This is the ONLY mechanism for stationary location updates. It is always-on via
 * WorkManager and runs at adaptive intervals:
 *   0–20 min at stop   → every 2 min  (just arrived — get accurate place name quickly)
 *   20–60 min at stop  → every 10 min (settled — moderate frequency)
 *   60+ min at stop    → every 15 min (long stop — conserve battery)
 *
 * ## Why self-rescheduling OneTimeWorkRequest (not PeriodicWorkRequest):
 * Android's minimum PeriodicWorkRequest interval is 15 min. We need 2 min for fresh
 * arrivals. Self-rescheduling OneTimeWorkRequests with setExpedited() bypass Doze and
 * achieve sub-5-minute intervals reliably on Samsung devices.
 *
 * ## Transit handoff:
 * MotionPollerWorker owns the IN_TRANSIT state. This worker detects transit and simply
 * reschedules itself at the short interval — it will naturally resume when MotionPoller
 * ends the transit and this worker next fires.
 *
 * Registered in BootReceiver (survives reboots) and MainActivity.initLocationTracking()
 * (first run / app updates). Never triggered from app open for ongoing updates.
 */
class LocationHeartbeatWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {

    companion object {
        private const val TAG   = "RupertAI"
        const val WORK_NAME     = "rupert-location-heartbeat"

        /**
         * Schedules the next heartbeat tick at [delayMinutes] from now.
         * Uses REPLACE so a second call cancels any pending tick and sets a fresh one.
         *
         * NOTE: Android 12+ (enforced hard on API 36) prohibits combining
         * setExpedited() with setInitialDelay() — expedited jobs must run immediately.
         * Delayed ticks use a normal (non-expedited) request so the delay is respected.
         * The Doze-bypass benefit of expedited only matters for the immediate trigger
         * (scheduleIfNeeded), not for the delayed follow-up ticks.
         */
        fun scheduleNext(context: Context, delayMinutes: Long) {
            val req = OneTimeWorkRequestBuilder<LocationHeartbeatWorker>()
                .setInitialDelay(delayMinutes, TimeUnit.MINUTES)
                // No setExpedited here — Android forbids delay + expedited together.
                // Normal priority is fine for scheduled ticks; the job will run when
                // the delay elapses unless Doze is active, in which case it defers
                // until the next Doze maintenance window (acceptable for heartbeat).
                .setConstraints(
                    Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
                )
                .build()
            WorkManager.getInstance(context)
                .enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.REPLACE, req)
            Log.d(TAG, "LocationHeartbeat: next tick in ${delayMinutes}min")
        }

        /**
         * Called on first install, app update, and device reboot.
         * Fires immediately (no delay) with setExpedited() so the first checkin
         * happens right away regardless of Doze state.
         */
        fun scheduleIfNeeded(context: Context) {
            val req = OneTimeWorkRequestBuilder<LocationHeartbeatWorker>()
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .setConstraints(
                    Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
                )
                .build()
            WorkManager.getInstance(context)
                .enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.KEEP, req)
            Log.d(TAG, "LocationHeartbeat: scheduleIfNeeded — immediate expedited tick queued")
        }

        fun cancel(context: Context) {
            WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME)
        }
    }

    override suspend fun doWork(): Result {
        if (LocationState.isInTransit(applicationContext)) {
            // MotionPollerWorker is running — don't interfere.
            // Reschedule at short interval; we'll resume normal checkins after arrival.
            Log.i(TAG, "LocationHeartbeat: in transit — rescheduling at short interval")
            scheduleNext(applicationContext, Config.LOCATION_HEARTBEAT_SHORT_MIN)
            return Result.success()
        }

        // AR-resilience: an app UPDATE puts the app in the stopped state and
        // DROPS the ActivityRecognition registration, which only re-arms on app-open or reboot.
        // Densification then stays dead (every fix "still"/15-min) until the app is reopened.
        // This heartbeat survives updates, so re-arm AR here
        // every tick: recovery is guaranteed within one interval (≤15 min, usually 2) with no
        // app-open needed. Idempotent (FLAG_UPDATE_CURRENT) and only when not in transit.
        ensureActivityTransitionsRegistered(applicationContext)

        // Send checkin to keep devices/primary.location.updatedAt fresh
        LocationTracker.sendCheckin(applicationContext)

        // Compute adaptive next interval based on how long we've been at this stop.
        // stopStartMs is set by LocationState.endTransit(); defaults to 0 (use short).
        val stopStartMs = LocationState.getStopStartMs(applicationContext)
        val stopAgeMin = if (stopStartMs > 0L) {
            (System.currentTimeMillis() - stopStartMs) / 60_000L
        } else {
            0L
        }

        val nextIntervalMin = when {
            stopAgeMin < Config.LOCATION_HEARTBEAT_SHORT_THRESH_MIN  -> Config.LOCATION_HEARTBEAT_SHORT_MIN
            stopAgeMin < Config.LOCATION_HEARTBEAT_MEDIUM_THRESH_MIN -> Config.LOCATION_HEARTBEAT_MEDIUM_MIN
            else                                                      -> Config.LOCATION_HEARTBEAT_LONG_MIN
        }

        Log.i(TAG, "LocationHeartbeat: stopAge=${stopAgeMin}min → next in ${nextIntervalMin}min")
        scheduleNext(applicationContext, nextIntervalMin)
        return Result.success()
    }
}
