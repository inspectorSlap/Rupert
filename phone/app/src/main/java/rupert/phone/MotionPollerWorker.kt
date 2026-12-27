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
 * Self-rescheduling poller active only during IN_TRANSIT.
 *
 * Runs every LOCATION_TRANSIT_POLL_INTERVAL_MIN. Each tick delegates to
 * LocationTracker.onTransitPoll which handles waypoint timing, convergence
 * checks, and arrival detection. Stops chaining when no longer in transit.
 *
 * Started by LocationTracker on departure; cancelled by LocationTracker on arrival.
 */
class MotionPollerWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {

    companion object {
        private const val TAG   = "RupertAI"
        const val WORK_NAME     = "rupert-motion-poller"

        fun scheduleNext(context: Context) {
            // NOTE: setExpedited() cannot be combined with setInitialDelay() on API 31+
            // (enforced as a hard crash on API 36). Transit polls have a 1-min delay,
            // so they use normal priority. WorkManager's REPLACE policy ensures only
            // one poll chain runs at a time; Doze deferral of up to ~10 min is
            // acceptable since the geofence ENTER handler closes transit immediately
            // on return home regardless.
            //
            // No network constraint: the poller must run regardless of connectivity so
            // the orphaned-transit guard fires even without signal (e.g. in a tunnel).
            // sendEvent() already handles network failures silently — the poll itself
            // is purely local state work that must not be deferred by network absence.
            val req = OneTimeWorkRequestBuilder<MotionPollerWorker>()
                .setInitialDelay(Config.LOCATION_TRANSIT_POLL_INTERVAL_MIN, TimeUnit.MINUTES)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.REPLACE, req)
        }

        fun cancel(context: Context) {
            WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME)
        }
    }

    override suspend fun doWork(): Result {
        if (!LocationState.isInTransit(applicationContext)) {
            Log.i(TAG, "MotionPoller: not in transit — stopping chain")
            return Result.success()
        }

        Log.i(TAG, "MotionPoller: tick")
        LocationTracker.onTransitPoll(applicationContext)

        // Re-check after the poll: arrival detection inside onTransitPoll may have ended transit
        if (LocationState.isInTransit(applicationContext)) {
            scheduleNext(applicationContext)
        } else {
            Log.i(TAG, "MotionPoller: transit ended during tick — not rescheduling")
        }
        return Result.success()
    }
}

// MotionState is kept for backward-compatibility with any existing references,
// but LocationState is now the authoritative state store.
object MotionState {
    private const val PREFS = "motion_state"
    private const val KEY_IN_MOTION = "in_motion"

    fun setInMotion(context: Context, value: Boolean) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit().putBoolean(KEY_IN_MOTION, value).apply()
    }

    fun isInMotion(context: Context): Boolean =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getBoolean(KEY_IN_MOTION, false)
}
