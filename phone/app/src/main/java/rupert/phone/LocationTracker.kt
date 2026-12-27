package rupert.phone

import android.Manifest
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.util.Log
import androidx.core.content.ContextCompat
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingRequest
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.time.LocalDate
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.math.*

private const val TAG = "RupertAI"
private const val GEOFENCE_REQUEST_ID = "rupert-location"

private val locationHttp = OkHttpClient.Builder()
    .connectTimeout(10, TimeUnit.SECONDS)
    .readTimeout(15, TimeUnit.SECONDS)
    .build()

object LocationTracker {

    // ── Phase 1: motion detected ──────────────────────────────────────────────
    // Called by ActivityTransitionReceiver on EXIT_STILL.
    // Records timestamp so geofence exit can confirm real departure vs GPS drift.
    fun onMotionDetected(context: Context) {
        LocationState.recordMotionDetected(context)
        Log.i(TAG, "LocationTracker: motion detected — watching for geofence exit")
    }

    /**
     * Continuous-activity transit trigger. ActivityRecognition enter events (in_vehicle instant,
     * walking/running/on_bicycle) drive IN_TRANSIT directly — INDEPENDENT of the dead
     * geofence EXIT — so the dense motion poller runs on every trip and the stops between
     * the sparse 15-min stationary heartbeats get captured. Records the activity for the
     * fix payload. Idempotent while already in transit. The MotionPoller's convergence
     * check ends transit on arrival (and, if you never actually left home, the arrival
     * lands at home → the server's Home gate drops it — no phantom stop).
     */
    fun onActivityMotion(context: Context, activity: String) {
        LocationState.setCurrentActivity(context, activity)
        if (LocationState.isInTransit(context)) return
        LocationState.recordMotionDetected(context)
        LocationState.startTransit(context)
        MotionPollerWorker.scheduleNext(context)
        Log.i(TAG, "LocationTracker: onActivityMotion($activity) → IN_TRANSIT (dense polling, activity-driven)")
    }

    // ── Phase 2: geofence exited ──────────────────────────────────────────────
    // Called by GeofenceReceiver on EXIT transition. The geofence firing IS
    // the departure signal — we enter IN_TRANSIT immediately so the motion
    // poller starts even if GPS is cold/unavailable (Doze mode). GPS fix is
    // attempted for the departure event coords; if it fails we still track
    // the trip and the server will receive waypoints and arrival later.
    suspend fun onGeofenceExited(context: Context): Unit = withContext(Dispatchers.IO) {
        if (LocationState.isInTransit(context)) {
            Log.i(TAG, "LocationTracker: geofence exit ignored — already in transit")
            return@withContext
        }

        // Start transit and poller BEFORE attempting GPS — don't gate the state
        // change on a fix that may time out in Doze mode.
        LocationState.startTransit(context)
        MotionPollerWorker.scheduleNext(context)

        val loc = getFix(context)
        if (loc != null) {
            Log.i(TAG, "LocationTracker: departure confirmed — IN_TRANSIT, fix acquired")
            sendEvent(context, loc, "departure")
        } else {
            Log.w(TAG, "LocationTracker: departure — no GPS fix, transit started (waypoints will follow)")
        }
    }

    // ── Phase 3: geofence entered (return to known location) ─────────────────
    // Fires when we re-enter a previously geofenced location (home or last stop).
    // Immediately closes any open transit — no waypoint convergence needed.
    // This is the primary way "return home" is detected without waiting for the
    // motion poller to cycle.
    suspend fun onGeofenceEntered(context: Context): Unit = withContext(Dispatchers.IO) {
        if (!LocationState.isInTransit(context)) {
            Log.i(TAG, "LocationTracker: geofence enter ignored — not in transit")
            return@withContext
        }
        // Use GPS fix if available; fall back to saved geofence coords if not.
        // The geofence ENTER is a reliable arrival signal — don't skip the server
        // event just because the phone can't get a fresh fix indoors or in a car.
        val loc: android.location.Location = getFix(context) ?: run {
            val gf = LocationState.getActiveGeofence(context) ?: run {
                Log.w(TAG, "LocationTracker: geofence enter — no GPS fix and no saved geofence, closing transit locally only")
                LocationState.endTransit(context)
                MotionPollerWorker.cancel(context)
                return@withContext
            }
            Log.w(TAG, "LocationTracker: geofence enter — no GPS fix, using saved geofence coords (${gf.lat}, ${gf.lng})")
            android.location.Location("geofence").also {
                it.latitude  = gf.lat
                it.longitude = gf.lng
                it.accuracy  = gf.radiusMeters
                it.time      = System.currentTimeMillis()
            }
        }
        Log.i(TAG, "LocationTracker: arrival confirmed via geofence enter (provider=${loc.provider})")
        sendEvent(context, loc, "arrival")
        endTransitAndRegisterGeofence(context, loc)
    }

    // ── Location heartbeat checkin ────────────────────────────────────────────
    // Called by LocationHeartbeatWorker — a true background PeriodicWorkRequest that
    // fires at adaptive intervals (2/10/15 min) regardless of app open state.
    // The worker's schedule is the rate limiter; no debounce needed here.
    // Never call this when IN_TRANSIT — MotionPollerWorker owns that state.
    //
    // GPS fallback strategy (in order):
    //   1. Fresh GPS fix via FusedLocationProvider (15s timeout)
    //   2. Cached last known location from FusedLocationProvider
    //   3. Active geofence coordinates (last known stop position, approximate)
    //
    // If all three fail we log a warning and skip. The next heartbeat will retry.
    suspend fun sendCheckin(context: Context): Unit = withContext(Dispatchers.IO) {
        if (LocationState.isInTransit(context)) {
            Log.i(TAG, "LocationTracker: heartbeat checkin skipped — in transit")
            return@withContext
        }

        val loc = getFix(context) ?: run {
            // GPS and last-known both unavailable — fall back to geofence coords.
            // The active geofence is always at our last stop, so it's a valid
            // approximate position when the phone can't get a fresh fix.
            val gf = LocationState.getActiveGeofence(context)
            if (gf != null) {
                Log.w(TAG, "LocationTracker: heartbeat — no GPS fix, using geofence fallback (${gf.lat}, ${gf.lng})")
                val synthetic = android.location.Location("geofence").also {
                    it.latitude  = gf.lat
                    it.longitude = gf.lng
                    it.accuracy  = gf.radiusMeters  // radius as accuracy proxy
                    it.time      = System.currentTimeMillis()
                }
                synthetic
            } else {
                Log.w(TAG, "LocationTracker: heartbeat — no GPS fix and no geofence, skipping")
                return@withContext
            }
        }

        Log.i(TAG, "LocationTracker: heartbeat checkin (${loc.latitude}, ${loc.longitude}, provider=${loc.provider})")
        sendEvent(context, loc, "checkin")
    }

    // ── Transit polling (called by MotionPollerWorker every 1 min) ────────────
    suspend fun onTransitPoll(context: Context): Unit = withContext(Dispatchers.IO) {
        if (!LocationState.isInTransit(context)) return@withContext

        // Orphaned transit guard — auto-close after 4 hours
        val age = System.currentTimeMillis() - LocationState.getTransitStartMs(context)
        if (age > Config.LOCATION_MAX_TRANSIT_MS) {
            Log.w(TAG, "LocationTracker: orphaned transit (${age / 60_000} min) — auto-closing")
            val loc = getFix(context)
            if (loc != null) sendEvent(context, loc, "arrival")
            endTransitAndRegisterGeofence(context, loc)
            return@withContext
        }

        val loc = getFix(context) ?: return@withContext

        val lastWp = LocationState.getLastWaypoint(context)
        val waypointIntervalMs = Config.LOCATION_WAYPOINT_INTERVAL_MIN * 60_000L
        val sinceLastWp = if (lastWp != null) System.currentTimeMillis() - lastWp.timeMs else Long.MAX_VALUE
        val isWaypointTick = sinceLastWp >= waypointIntervalMs

        // Arrival check runs every poll tick (every 1 min) once we have a reference
        // waypoint — decoupled from the 5-min waypoint send cadence.
        // Minimum detection: ~6 min (waypoint 1 fires at min 5, sets reference;
        // min 6 poll compares current vs min-5 fix — arrival if within 305m).
        // in_vehicle gate is unchanged: traffic suppression still applies.
        val activity = LocationState.getCurrentActivity(context)
        if (lastWp != null) {
            val dist = haversineMeters(loc.latitude, loc.longitude, lastWp.lat, lastWp.lng)
            val likelyParked = dist <= Config.LOCATION_PARKED_RADIUS_METERS
            if ((likelyParked || activity != "in_vehicle") && dist <= Config.LOCATION_ARRIVAL_RADIUS_METERS) {
                Log.i(TAG, "LocationTracker: arrival detected (${dist.toInt()}m from last waypoint, activity=$activity, likelyParked=$likelyParked)")
                sendEvent(context, loc, "arrival")
                endTransitAndRegisterGeofence(context, loc)
                return@withContext
            }
        }

        // Waypoint send is still rate-limited to every WAYPOINT_INTERVAL_MIN.
        if (!isWaypointTick) return@withContext

        // Still moving — log waypoint and advance reference point
        sendEvent(context, loc, "waypoint")
        LocationState.advanceWaypoint(context, loc.latitude, loc.longitude)
    }

    // ── Geofence registration ─────────────────────────────────────────────────
    // Creates a new geofence at the given coords and persists it for boot recovery.
    fun registerGeofence(context: Context, lat: Double, lng: Double) {
        if (!hasLocationPermission(context)) return
        val radius = Config.LOCATION_DEPARTURE_RADIUS_METERS
        LocationState.setActiveGeofence(context, lat, lng, radius)

        val geofence = Geofence.Builder()
            .setRequestId(GEOFENCE_REQUEST_ID)
            .setCircularRegion(lat, lng, radius)
            .setExpirationDuration(Geofence.NEVER_EXPIRE)
            // ENTER: fires when returning to this location (handles return-home)
            // EXIT:  fires when departing (handles departure detection)
            .setTransitionTypes(
                Geofence.GEOFENCE_TRANSITION_EXIT or Geofence.GEOFENCE_TRANSITION_ENTER
            )
            .build()

        val request = GeofencingRequest.Builder()
            .setInitialTrigger(0)  // don't fire on registration
            .addGeofence(geofence)
            .build()

        val pi = geofencePendingIntent(context)

        @Suppress("MissingPermission")
        LocationServices.getGeofencingClient(context)
            .addGeofences(request, pi)
            .addOnSuccessListener { Log.i(TAG, "Geofence set at ($lat, $lng) r=${radius}m") }
            .addOnFailureListener { e -> Log.w(TAG, "Geofence registration failed: ${e.message}") }
    }

    // Re-registers the geofence that was active before an app restart.
    // Called from BootReceiver to restore the geofence after device reboot.
    fun restoreGeofenceAfterBoot(context: Context) {
        val gf = LocationState.getActiveGeofence(context) ?: run {
            Log.i(TAG, "LocationTracker: no saved geofence to restore")
            return
        }
        // If we were in transit before the reboot, reset to stationary and re-fence
        if (LocationState.isInTransit(context)) {
            Log.i(TAG, "LocationTracker: was in transit before reboot — resetting to stationary")
            LocationState.endTransit(context)
        }
        Log.i(TAG, "LocationTracker: restoring geofence at (${gf.lat}, ${gf.lng})")
        registerGeofence(context, gf.lat, gf.lng)
    }

    // ── Private helpers ───────────────────────────────────────────────────────

    private fun endTransitAndRegisterGeofence(context: Context, loc: Location?) {
        LocationState.endTransit(context)
        MotionPollerWorker.cancel(context)
        if (loc != null) registerGeofence(context, loc.latitude, loc.longitude)
    }

    private suspend fun sendEvent(context: Context, loc: Location, locationType: String) {
        val payload = JSONObject().apply {
            put("sessionDate", LocalDate.now().toString())
            put("deviceId", deviceId())
            put("location", JSONObject().apply {
                put("locationType", locationType)
                put("lat", loc.latitude)
                put("lng", loc.longitude)
                put("activityStatus", LocationState.getCurrentActivity(context))
                if (loc.hasAccuracy()) put("accuracyMeters", loc.accuracy.toDouble())
            })
        }
        try {
            val req = Request.Builder()
                .url(Config.INGEST_URL)
                .post(payload.toString().toRequestBody("application/json".toMediaType()))
                .header("Authorization", "Bearer ${Config.BRIDGE_SECRET}")
                .build()
            locationHttp.newCall(req).execute().use { resp ->
                Log.i(TAG, "LocationTracker: $locationType → ${resp.code}")
                if (!resp.isSuccessful) {
                    Log.w(TAG, "LocationTracker: $locationType failed ${resp.code}: ${resp.body?.string()?.take(200)}")
                }
            }
        } catch (e: Exception) {
            Log.e(TAG, "LocationTracker: sendEvent($locationType) error: ${e.message}", e)
        }
    }

    @Suppress("MissingPermission")
    private suspend fun getFix(context: Context): Location? {
        if (!hasLocationPermission(context)) return null
        val client = LocationServices.getFusedLocationProviderClient(context)

        // 1. Try high-accuracy fresh fix (15s hard timeout — prevents worker from
        //    hanging indefinitely when Doze blocks the FusedLocationProvider).
        val cts = CancellationTokenSource()
        val freshLoc = withTimeoutOrNull(15_000L) {
            try {
                suspendCancellableCoroutine<Location?> { cont ->
                    cont.invokeOnCancellation { cts.cancel() }
                    client.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, cts.token)
                        .addOnSuccessListener { loc: Location? -> if (cont.isActive) cont.resume(loc) }
                        .addOnFailureListener { e ->
                            Log.w(TAG, "LocationTracker: GPS fix failed: ${e.message}")
                            if (cont.isActive) cont.resume(null)
                        }
                }
            } catch (e: Exception) {
                Log.w(TAG, "LocationTracker: getFix exception: ${e.message}")
                null
            }
        } ?: run {
            Log.w(TAG, "LocationTracker: getCurrentLocation timed out (15s) — trying lastLocation")
            cts.cancel()
            null
        }
        if (freshLoc != null) return freshLoc

        // 2. Fallback to last known location (cached by FusedLocationProvider).
        //    Useful when Doze mode blocks a fresh fix — the last cache is usually
        //    recent enough for departure/waypoint events.
        return try {
            suspendCancellableCoroutine<Location?> { cont ->
                client.lastLocation
                    .addOnSuccessListener { loc: Location? ->
                        if (loc != null) Log.i(TAG, "LocationTracker: using last known location (±${loc.accuracy.toInt()}m)")
                        if (cont.isActive) cont.resume(loc)
                    }
                    .addOnFailureListener { e ->
                        Log.w(TAG, "LocationTracker: lastLocation failed: ${e.message}")
                        if (cont.isActive) cont.resume(null)
                    }
            }
        } catch (e: Exception) {
            Log.w(TAG, "LocationTracker: lastLocation exception: ${e.message}")
            null
        }
    }

    private fun geofencePendingIntent(context: Context): PendingIntent {
        val intent = Intent(GeofenceReceiver.ACTION).apply {
            setClass(context, GeofenceReceiver::class.java)
        }
        return PendingIntent.getBroadcast(
            context, 0, intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        )
    }

    private fun hasLocationPermission(context: Context) =
        ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED

}

fun haversineMeters(lat1: Double, lng1: Double, lat2: Double, lng2: Double): Double {
    val r = 6_371_000.0
    val dLat = Math.toRadians(lat2 - lat1)
    val dLng = Math.toRadians(lng2 - lng1)
    val a = sin(dLat / 2).pow(2) +
        cos(Math.toRadians(lat1)) * cos(Math.toRadians(lat2)) * sin(dLng / 2).pow(2)
    return r * 2 * atan2(sqrt(a), sqrt(1 - a))
}
