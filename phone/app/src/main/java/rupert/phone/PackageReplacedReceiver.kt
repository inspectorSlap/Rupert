package rupert.phone

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * Recovers location tracking IMMEDIATELY after this app is updated.
 *
 * An app update (reinstall / Play update / `adb install -r`) puts the app in the stopped state
 * and drops the ActivityRecognition transition registration, which otherwise only re-arms on
 * app-open or reboot. Without this, movement-triggered densification stays dead until the user
 * happens to reopen the app, and a whole car trip can produce a single "still"/checkin fix.
 * `MY_PACKAGE_REPLACED` is delivered only to our own app right after it is replaced, so it is the
 * precise hook to re-arm.
 *
 * Belt-and-suspenders with the heartbeat worker's per-tick re-arm: this gives instant recovery,
 * the heartbeat guarantees recovery within one interval even if this broadcast is missed.
 */
class PackageReplacedReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        Log.i("RupertAI", "PackageReplaced: re-arming location tracking after app update")
        LocationTracker.restoreGeofenceAfterBoot(context)
        ensureActivityTransitionsRegistered(context)
        LocationHeartbeatWorker.scheduleIfNeeded(context)
    }
}
