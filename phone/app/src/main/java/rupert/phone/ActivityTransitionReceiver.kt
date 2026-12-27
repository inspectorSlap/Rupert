package rupert.phone

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import com.google.android.gms.location.ActivityTransition
import com.google.android.gms.location.ActivityTransitionResult
import com.google.android.gms.location.DetectedActivity

/**
 * Receives Activity Recognition transitions and drives the location state machine.
 *
 * Two roles:
 *   1. Track current activity type (walking, in_vehicle, etc.) in LocationState
 *      so LocationTracker can include it in payloads and use it for arrival detection
 *      (IN_VEHICLE blocks arrival even when coordinates converge).
 *
 *   2. STILL→moving (EXIT_STILL): Phase 1 of departure detection.
 *      Records motion timestamp in LocationState. LocationTracker.onGeofenceExited
 *      (Phase 2) confirms departure only if this timestamp is recent enough.
 *
 *   3. moving→STILL (ENTER_STILL): Clears the in-motion flag. Does NOT declare
 *      arrival — that is determined by the convergence check in MotionPollerWorker.
 */
class ActivityTransitionReceiver : BroadcastReceiver() {

    companion object {
        private const val TAG = "RupertAI"
        const val ACTION = BuildConfig.APPLICATION_ID + ".ACTIVITY_TRANSITION"
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (!ActivityTransitionResult.hasResult(intent)) return
        val result = ActivityTransitionResult.extractResult(intent) ?: return

        for (event in result.transitionEvents) {
            when (event.activityType) {

                DetectedActivity.STILL -> when (event.transitionType) {
                    ActivityTransition.ACTIVITY_TRANSITION_EXIT -> {
                        // STILL→moving: Phase 1 of departure detection
                        Log.i(TAG, "ActivityTransition: STILL→moving")
                        LocationTracker.onMotionDetected(context)
                    }
                    ActivityTransition.ACTIVITY_TRANSITION_ENTER -> {
                        // moving→STILL: phone stopped, but arrival is confirmed by convergence
                        Log.i(TAG, "ActivityTransition: moving→STILL")
                        LocationState.setCurrentActivity(context, "still")
                    }
                }

                // Motion enter events now DRIVE transit directly — dense
                // polling on continuous activity, no longer gated on the dead geofence EXIT.
                DetectedActivity.IN_VEHICLE -> if (event.transitionType == ActivityTransition.ACTIVITY_TRANSITION_ENTER) {
                    Log.i(TAG, "ActivityTransition: entering IN_VEHICLE → transit")
                    LocationTracker.onActivityMotion(context, "in_vehicle")   // in a car = leaving, instantly
                }

                DetectedActivity.WALKING -> if (event.transitionType == ActivityTransition.ACTIVITY_TRANSITION_ENTER) {
                    Log.i(TAG, "ActivityTransition: entering WALKING → transit")
                    LocationTracker.onActivityMotion(context, "walking")      // Android's ENTER = sustained walk
                }

                DetectedActivity.RUNNING -> if (event.transitionType == ActivityTransition.ACTIVITY_TRANSITION_ENTER) {
                    Log.i(TAG, "ActivityTransition: entering RUNNING → transit")
                    LocationTracker.onActivityMotion(context, "running")
                }

                DetectedActivity.ON_BICYCLE -> if (event.transitionType == ActivityTransition.ACTIVITY_TRANSITION_ENTER) {
                    Log.i(TAG, "ActivityTransition: entering ON_BICYCLE → transit")
                    LocationTracker.onActivityMotion(context, "on_bicycle")
                }
            }
        }
    }
}
