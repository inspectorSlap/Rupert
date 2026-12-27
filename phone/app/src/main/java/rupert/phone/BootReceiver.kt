package rupert.phone

import android.Manifest
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import java.util.concurrent.TimeUnit

class BootReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        Log.i("BootReceiver", "Boot complete — rescheduling workers and restoring location state")

        val wm   = WorkManager.getInstance(context)
        val net  = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        val wifi = Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).build()

        wm.enqueueUniquePeriodicWork(
            "rupert-health-sync",
            ExistingPeriodicWorkPolicy.UPDATE,
            PeriodicWorkRequestBuilder<HealthSyncWorker>(Config.SYNC_INTERVAL_MINUTES, TimeUnit.MINUTES)
                .setConstraints(net).build()
        )

        wm.enqueueUniquePeriodicWork(
            "rupert-body-sync",
            ExistingPeriodicWorkPolicy.UPDATE,
            PeriodicWorkRequestBuilder<BodySyncWorker>(Config.BODY_SYNC_INTERVAL_MINUTES, TimeUnit.MINUTES)
                .setConstraints(net).build()
        )

        wm.enqueueUniquePeriodicWork(
            "rupert-prusa-sync",
            ExistingPeriodicWorkPolicy.UPDATE,
            PeriodicWorkRequestBuilder<PrusaSyncWorker>(Config.PRUSA_SYNC_INTERVAL_MINUTES, TimeUnit.MINUTES)
                .setConstraints(wifi).build()
        )

        // Location: restore geofence + activity transitions so the event-driven state
        // machine resumes. Also restart the adaptive heartbeat so stationary checkins
        // keep flowing without ever opening the app.
        LocationTracker.restoreGeofenceAfterBoot(context)
        ensureActivityTransitionsRegistered(context)
        LocationHeartbeatWorker.scheduleIfNeeded(context)

        Log.i("BootReceiver", "Boot setup complete")
    }
}

/**
 * Registers (or idempotently re-registers) the ActivityRecognition transition updates that
 * drive movement-triggered densification. Top-level so BootReceiver (reboot), the heartbeat
 * worker (self-heal after an app UPDATE, which drops the AR registration and leaves
 * densification dead until the app is reopened), and
 * PackageReplacedReceiver can all call it. Idempotent: FLAG_UPDATE_CURRENT means repeat calls
 * just refresh the same PendingIntent, so it is safe to call every heartbeat tick. No-ops
 * (logs a warning) without ACTIVITY_RECOGNITION permission.
 */
fun ensureActivityTransitionsRegistered(context: Context) {
    val hasActivityPerm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        ContextCompat.checkSelfPermission(context, Manifest.permission.ACTIVITY_RECOGNITION) ==
            PackageManager.PERMISSION_GRANTED
    } else true

    if (!hasActivityPerm) {
        Log.w("RupertAI", "ensureActivityTransitionsRegistered: ACTIVITY_RECOGNITION not granted — skipping")
        return
    }

    try {
        val transitions = buildActivityTransitions()
        val request = com.google.android.gms.location.ActivityTransitionRequest(transitions)
        val intent = Intent(ActivityTransitionReceiver.ACTION).apply {
            setClass(context, ActivityTransitionReceiver::class.java)
        }
        val pi = PendingIntent.getBroadcast(
            context, 0, intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        )
        com.google.android.gms.location.ActivityRecognition.getClient(context)
            .requestActivityTransitionUpdates(request, pi)
            .addOnSuccessListener { Log.i("RupertAI", "Activity transitions registered") }
            .addOnFailureListener { e -> Log.w("RupertAI", "Activity transition reg failed: ${e.message}") }
    } catch (e: Exception) {
        Log.w("RupertAI", "ensureActivityTransitionsRegistered: ${e.message}")
    }
}

// Shared transition list used by both BootReceiver and MainActivity
fun buildActivityTransitions(): List<com.google.android.gms.location.ActivityTransition> {
    val types = listOf(
        com.google.android.gms.location.DetectedActivity.STILL,
        com.google.android.gms.location.DetectedActivity.IN_VEHICLE,
        com.google.android.gms.location.DetectedActivity.WALKING,
        com.google.android.gms.location.DetectedActivity.RUNNING,
        com.google.android.gms.location.DetectedActivity.ON_BICYCLE,
    )
    return types.flatMap { type ->
        listOf(
            com.google.android.gms.location.ActivityTransition.Builder()
                .setActivityType(type)
                .setActivityTransition(com.google.android.gms.location.ActivityTransition.ACTIVITY_TRANSITION_ENTER)
                .build(),
            com.google.android.gms.location.ActivityTransition.Builder()
                .setActivityType(type)
                .setActivityTransition(com.google.android.gms.location.ActivityTransition.ACTIVITY_TRANSITION_EXIT)
                .build(),
        )
    }
}
