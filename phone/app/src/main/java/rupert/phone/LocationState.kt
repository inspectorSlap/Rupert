package rupert.phone

import android.content.Context

/**
 * SharedPreferences-backed location state. Survives app restarts and is the
 * single source of truth for the state machine in LocationTracker.
 */
object LocationState {
    private const val PREFS = "location_state_v2"

    private const val KEY_STATE               = "state"
    private const val KEY_GEOFENCE_LAT        = "geofence_lat"
    private const val KEY_GEOFENCE_LNG        = "geofence_lng"
    private const val KEY_GEOFENCE_RADIUS     = "geofence_radius_m"
    private const val KEY_MOTION_DETECTED_AT  = "motion_detected_at_ms"
    private const val KEY_LAST_WP_TIME        = "last_wp_time_ms"
    private const val KEY_LAST_WP_LAT         = "last_wp_lat"
    private const val KEY_LAST_WP_LNG         = "last_wp_lng"
    private const val KEY_PREV_WP_LAT         = "prev_wp_lat"
    private const val KEY_PREV_WP_LNG         = "prev_wp_lng"
    private const val KEY_TRANSIT_START       = "transit_start_ms"
    private const val KEY_CURRENT_ACTIVITY    = "current_activity"
    private const val KEY_LAST_CHECKIN_MS     = "last_checkin_ms"
    private const val KEY_STOP_START_MS       = "stop_start_ms"

    const val STATE_STATIONARY = "stationary"
    const val STATE_IN_TRANSIT = "in_transit"

    data class GeofenceDef(val lat: Double, val lng: Double, val radiusMeters: Float)
    data class WaypointRef(val lat: Double, val lng: Double, val timeMs: Long)

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    // ── State ─────────────────────────────────────────────────────────────────

    fun getState(context: Context): String =
        prefs(context).getString(KEY_STATE, STATE_STATIONARY) ?: STATE_STATIONARY

    fun isInTransit(context: Context) = getState(context) == STATE_IN_TRANSIT

    // ── Geofence (persisted so it can be re-registered after app restart) ─────

    fun getActiveGeofence(context: Context): GeofenceDef? {
        val p = prefs(context)
        val lat = p.getFloat(KEY_GEOFENCE_LAT, Float.NaN).toDouble()
        val lng = p.getFloat(KEY_GEOFENCE_LNG, Float.NaN).toDouble()
        if (lat.isNaN() || lng.isNaN()) return null
        val radius = p.getFloat(KEY_GEOFENCE_RADIUS, Config.LOCATION_DEPARTURE_RADIUS_METERS)
        return GeofenceDef(lat, lng, radius)
    }

    fun setActiveGeofence(
        context: Context,
        lat: Double,
        lng: Double,
        radiusMeters: Float = Config.LOCATION_DEPARTURE_RADIUS_METERS,
    ) {
        prefs(context).edit()
            .putFloat(KEY_GEOFENCE_LAT, lat.toFloat())
            .putFloat(KEY_GEOFENCE_LNG, lng.toFloat())
            .putFloat(KEY_GEOFENCE_RADIUS, radiusMeters)
            .apply()
    }

    // ── Motion detection (GPS drift guard) ────────────────────────────────────

    fun recordMotionDetected(context: Context) {
        prefs(context).edit()
            .putLong(KEY_MOTION_DETECTED_AT, System.currentTimeMillis())
            .apply()
    }

    fun getMotionDetectedAt(context: Context): Long =
        prefs(context).getLong(KEY_MOTION_DETECTED_AT, 0L)

    // ── Current activity type (written by ActivityTransitionReceiver) ─────────

    fun setCurrentActivity(context: Context, activity: String) {
        prefs(context).edit().putString(KEY_CURRENT_ACTIVITY, activity).apply()
    }

    fun getCurrentActivity(context: Context): String =
        prefs(context).getString(KEY_CURRENT_ACTIVITY, "unknown") ?: "unknown"

    // ── Waypoint tracking ─────────────────────────────────────────────────────

    fun getLastWaypoint(context: Context): WaypointRef? {
        val p = prefs(context)
        val lat = p.getFloat(KEY_LAST_WP_LAT, Float.NaN).toDouble()
        val lng = p.getFloat(KEY_LAST_WP_LNG, Float.NaN).toDouble()
        val t   = p.getLong(KEY_LAST_WP_TIME, 0L)
        if (lat.isNaN() || lng.isNaN() || t == 0L) return null
        return WaypointRef(lat, lng, t)
    }

    fun getPrevWaypoint(context: Context): WaypointRef? {
        val p = prefs(context)
        val lat = p.getFloat(KEY_PREV_WP_LAT, Float.NaN).toDouble()
        val lng = p.getFloat(KEY_PREV_WP_LNG, Float.NaN).toDouble()
        if (lat.isNaN() || lng.isNaN()) return null
        return WaypointRef(lat, lng, 0L)
    }

    // Shifts last → prev, stores current as last
    fun advanceWaypoint(context: Context, lat: Double, lng: Double) {
        val p = prefs(context)
        val prevLat = p.getFloat(KEY_LAST_WP_LAT, Float.NaN)
        val prevLng = p.getFloat(KEY_LAST_WP_LNG, Float.NaN)
        p.edit()
            .putFloat(KEY_PREV_WP_LAT, prevLat)
            .putFloat(KEY_PREV_WP_LNG, prevLng)
            .putFloat(KEY_LAST_WP_LAT, lat.toFloat())
            .putFloat(KEY_LAST_WP_LNG, lng.toFloat())
            .putLong(KEY_LAST_WP_TIME, System.currentTimeMillis())
            .apply()
    }

    // ── Startup checkin debounce ──────────────────────────────────────────────

    fun getLastCheckinMs(context: Context): Long =
        prefs(context).getLong(KEY_LAST_CHECKIN_MS, 0L)

    fun recordCheckin(context: Context) {
        prefs(context).edit().putLong(KEY_LAST_CHECKIN_MS, System.currentTimeMillis()).apply()
    }

    // ── Stop start time (set when transit ends, cleared when transit starts) ──
    // Used by LocationHeartbeatWorker to compute adaptive polling interval:
    //   0–20 min at stop → 2 min, 20–60 min → 10 min, 60+ min → 15 min

    fun getStopStartMs(context: Context): Long =
        prefs(context).getLong(KEY_STOP_START_MS, 0L)

    fun recordStopStart(context: Context) {
        prefs(context).edit().putLong(KEY_STOP_START_MS, System.currentTimeMillis()).apply()
    }

    // ── Transit lifecycle ─────────────────────────────────────────────────────

    fun getTransitStartMs(context: Context): Long =
        prefs(context).getLong(KEY_TRANSIT_START, System.currentTimeMillis())

    fun startTransit(context: Context) {
        prefs(context).edit()
            .putString(KEY_STATE, STATE_IN_TRANSIT)
            .putLong(KEY_TRANSIT_START, System.currentTimeMillis())
            .remove(KEY_STOP_START_MS)
            .remove(KEY_LAST_WP_LAT).remove(KEY_LAST_WP_LNG).remove(KEY_LAST_WP_TIME)
            .remove(KEY_PREV_WP_LAT).remove(KEY_PREV_WP_LNG)
            .apply()
    }

    fun endTransit(context: Context) {
        prefs(context).edit()
            .putString(KEY_STATE, STATE_STATIONARY)
            .putLong(KEY_STOP_START_MS, System.currentTimeMillis())
            .remove(KEY_TRANSIT_START)
            .remove(KEY_LAST_WP_LAT).remove(KEY_LAST_WP_LNG).remove(KEY_LAST_WP_TIME)
            .remove(KEY_PREV_WP_LAT).remove(KEY_PREV_WP_LNG)
            .apply()
    }
}
