package rupert.phone

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofenceStatusCodes
import com.google.android.gms.location.GeofencingEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/**
 * Receives GeofencingClient EXIT and ENTER events and hands off to LocationTracker.
 *
 * EXIT → departure: triggers IN_TRANSIT state + motion poller
 * ENTER → return arrival: closes any open transit immediately — this is the
 *         primary mechanism for detecting "returned home" without waiting for
 *         the MotionPollerWorker's waypoint convergence cycle.
 */
class GeofenceReceiver : BroadcastReceiver() {

    companion object {
        private const val TAG = "RupertAI"
        const val ACTION = BuildConfig.APPLICATION_ID + ".GEOFENCE_TRANSITION"
    }

    override fun onReceive(context: Context, intent: Intent) {
        val event = GeofencingEvent.fromIntent(intent) ?: return
        if (event.hasError()) {
            Log.w(TAG, "GeofenceReceiver: error ${GeofenceStatusCodes.getStatusCodeString(event.errorCode)}")
            return
        }

        when (event.geofenceTransition) {
            Geofence.GEOFENCE_TRANSITION_EXIT -> {
                Log.i(TAG, "GeofenceReceiver: EXIT triggered")
                val pending = goAsync()
                CoroutineScope(Dispatchers.IO).launch {
                    try {
                        LocationTracker.onGeofenceExited(context)
                    } finally {
                        pending.finish()
                    }
                }
            }
            Geofence.GEOFENCE_TRANSITION_ENTER -> {
                Log.i(TAG, "GeofenceReceiver: ENTER triggered")
                val pending = goAsync()
                CoroutineScope(Dispatchers.IO).launch {
                    try {
                        LocationTracker.onGeofenceEntered(context)
                    } finally {
                        pending.finish()
                    }
                }
            }
            else -> Log.d(TAG, "GeofenceReceiver: unhandled transition ${event.geofenceTransition}")
        }
    }
}
