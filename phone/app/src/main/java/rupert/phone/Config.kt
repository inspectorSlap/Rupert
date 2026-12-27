package rupert.phone

/** Your settings come from phone/local.properties, through the build. The rest is the same for everyone. */
object Config {
    const val LIFE_URL    = BuildConfig.LIFE_URL
    const val WEB_APP_URL = BuildConfig.WEB_APP_URL

    const val INGEST_URL           = "$LIFE_URL/ingestHealth"
    const val BACKFILL_HEALTH_URL  = "$LIFE_URL/backfillHealth"
    const val INGEST_BODY_URL      = "$LIFE_URL/ingestBodyData"
    const val INGEST_PRUSA_URL     = "$LIFE_URL/ingestPrusa"
    const val BRAIN_INSIGHTS_URL   = "$LIFE_URL/getBrainInsights"
    const val NOTIFICATION_LOG_URL = "$LIFE_URL/getNotificationLog"
    const val PENDING_BOOKINGS_URL = "$LIFE_URL/getPendingBookingsWebhook"
    const val BRIDGE_CHAT_URL      = "$LIFE_URL/bridgeChat"
    const val CONFIRM_BOOKING_URL  = "$LIFE_URL/confirmBookingWebhook"
    const val TICK_NOW_URL         = "$LIFE_URL/brainTickNow"

    const val BRIDGE_SECRET = BuildConfig.BRIDGE_SECRET

    /** What Rupert says when you start talking to him in the car. */
    fun greeting(name: String = BuildConfig.OPERATOR_NAME): String =
        if (name.isEmpty()) "Hi, how can I help you?" else "Hi $name, how can I help you?"

    // Sync intervals
    const val SYNC_INTERVAL_MINUTES      = 30L  // Samsung Health sync
    const val BODY_SYNC_INTERVAL_MINUTES = 30L  // Health Connect body weight sync
    const val PRUSA_SYNC_INTERVAL_MINUTES = 5L  // PrusaLink local API sync

    // Location tracking — event-driven state machine
    // Geofence radius that triggers departure (STILL→moving + geofence exit = in transit)
    const val LOCATION_DEPARTURE_RADIUS_METERS = 152f   // ~500ft
    // Consecutive waypoint convergence radius that triggers arrival detection
    const val LOCATION_ARRIVAL_RADIUS_METERS = 305.0   // ~1000ft
    // Tight convergence radius that overrides the in_vehicle guard — two waypoints
    // this close mean the car is parked, regardless of Samsung's activity type lag.
    // Distinct from ARRIVAL_RADIUS: heavy traffic crawls 200-300m between fixes; parked = ≤50m.
    const val LOCATION_PARKED_RADIUS_METERS = 50.0
    // How often the transit poller wakes during active travel
    const val LOCATION_TRANSIT_POLL_INTERVAL_MIN = 1L
    // How often a waypoint coordinate is sent to the server during transit
    const val LOCATION_WAYPOINT_INTERVAL_MIN = 5L
    // Window after motion detection in which a geofence exit counts as departure (GPS drift guard)
    const val LOCATION_MOTION_WINDOW_MS = 3 * 60 * 1000L
    // Orphaned transit guard — auto-close any transit open longer than this
    const val LOCATION_MAX_TRANSIT_MS = 4 * 60 * 60 * 1000L

    // Location heartbeat intervals (AT_STOP adaptive schedule).
    // Time thresholds determine which interval fires next.
    const val LOCATION_HEARTBEAT_SHORT_MIN        = 2L   // 0–20 min at stop: pulse every 2 min
    const val LOCATION_HEARTBEAT_MEDIUM_MIN       = 10L  // 20–60 min at stop: pulse every 10 min
    const val LOCATION_HEARTBEAT_LONG_MIN         = 15L  // 60+ min at stop: pulse every 15 min
    const val LOCATION_HEARTBEAT_SHORT_THRESH_MIN = 20L  // boundary between short and medium
    const val LOCATION_HEARTBEAT_MEDIUM_THRESH_MIN= 60L  // boundary between medium and long

    // ElevenLabs — scoped to RupertAuto playback only (expensive, do not expand without thought)
    const val ELEVENLABS_API_KEY  = BuildConfig.ELEVENLABS_API_KEY
    const val ELEVENLABS_VOICE_ID = BuildConfig.ELEVENLABS_VOICE_ID
    const val ELEVENLABS_URL      = "https://api.elevenlabs.io/v1/text-to-speech"
}
