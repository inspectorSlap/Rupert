package rupert.phone

import android.Manifest
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.util.Log
import android.view.View
import android.view.animation.AlphaAnimation
import android.view.animation.Animation
import android.widget.ImageButton
import android.widget.PopupMenu
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.fragment.app.Fragment
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.BasalMetabolicRateRecord
import androidx.health.connect.client.records.BodyFatRecord
import androidx.health.connect.client.records.BodyWaterMassRecord
import androidx.health.connect.client.records.BoneMassRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.HeartRateVariabilityRmssdRecord
import androidx.health.connect.client.records.RestingHeartRateRecord
import androidx.health.connect.client.records.LeanBodyMassRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.lifecycle.lifecycleScope
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import kotlinx.coroutines.launch
import java.util.concurrent.TimeUnit

class MainActivity : AppCompatActivity() {

    companion object {
        private const val TAG                       = "RupertAI"
        private const val WORK_NAME_HEALTH          = "rupert-health-sync"
        private const val WORK_NAME_BODY            = "rupert-body-sync"
        private const val WORK_NAME_PRUSA           = "rupert-prusa-sync"
        private const val REQUEST_NOTIFICATION_PERM = 101
        private const val REQUEST_LOCATION_PERM     = 102
        private const val REQUEST_ACTIVITY_PERM     = 103
        // Hamburger menu item ids
        private const val MENU_DIRECTOR      = 1
        private const val MENU_NOTIFICATIONS = 2
        private const val MENU_CHAT          = 3
        private const val MENU_PWA           = 4
    }

    private val hcPermissions = setOf(
        HealthPermission.getReadPermission(WeightRecord::class),
        HealthPermission.getReadPermission(BodyFatRecord::class),
        HealthPermission.getReadPermission(SleepSessionRecord::class),
        HealthPermission.getReadPermission(HeartRateRecord::class),
        HealthPermission.getReadPermission(HeartRateVariabilityRmssdRecord::class),
        HealthPermission.getReadPermission(RestingHeartRateRecord::class),
        HealthPermission.getReadPermission(StepsRecord::class),
        // Body composition probe — see BodySyncWorker.probeBodyComposition()
        HealthPermission.getReadPermission(BoneMassRecord::class),
        HealthPermission.getReadPermission(LeanBodyMassRecord::class),
        HealthPermission.getReadPermission(BodyWaterMassRecord::class),
        HealthPermission.getReadPermission(BasalMetabolicRateRecord::class),
    )

    private val requestHcPermissions = registerForActivityResult(
        PermissionController.createRequestPermissionResultContract()
    ) { granted ->
        val all = granted.containsAll(hcPermissions)
        Log.i(TAG, "HC permissions result: granted=${granted.size}/${hcPermissions.size}, background=${HcBackground.PERMISSION in granted}")
        if (all) scheduleBodySync()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        // Set default fragment (the splash Home)
        if (savedInstanceState == null) {
            showFragment(HomeFragment(), "home")
        }

        // Top bar: hamburger menu (all utility) + live/heartbeat indicator
        setupTopBar()

        // Handle deep-link from notification taps
        handleNotificationIntent(intent)

        // Background setup
        RupertFirebaseMessagingService.createNotificationChannel(this)
        requestNotificationPermission()
        requestBatteryOptimizationExemption()
        registerFcmToken()
        requestLocationPermission()
        requestActivityRecognitionPermission()
        requestHealthPermissions()
        schedulePeriodicSync()
        schedulePrusaSync()
        initLocationTracking()
        requestHealthConnectPermissions()
        HealthBackfillWorker.scheduleIfNeeded(this)
    }

    // Called when the app is already running and the user taps a notification
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleNotificationIntent(intent)
    }

    /**
     * Dispatches intent from notification taps.
     *
     * - navigate_to=notifications  → switches to the Notifications/Director tab
     * - data carries a `route`     → OPERATOR notification → forward to the PWA
     *                                (<web app>/?open=<route>). The PWA is the
     *                                default operator channel; RupertDirector just forwards.
     * - type=booking_confirm       → legacy path: shows the Book It/Skip notification
     *                                (only hit if the plain-notification tap somehow
     *                                 still carries the old FCM data payload)
     */
    private fun handleNotificationIntent(intent: Intent?) {
        val extras = intent?.extras ?: return

        // Deep-link: any notification that wants to land on the Director screen
        if (extras.getString("navigate_to") == "notifications") {
            navigateToNotifications()
            return
        }

        // OPERATOR notification (sendOperatorPush with a `route`) → forward to the PWA.
        // This is the background/killed path: a notification-block push is shown by the
        // system tray and its tap launches this activity with the FCM `data` in extras —
        // onMessageReceived did NOT fire, so without this an operator_alert dead-ends on
        // Director home. (Foreground already forwards via onMessageReceived→showNotification.)
        // A route-LESS push is admin/director-level (lens health) and stays here, by design.
        val route = extras.getString("route")
        if (!route.isNullOrBlank()) {
            val pwaUrl = Config.WEB_APP_URL + "/?open=" + Uri.encode(route)
            Log.i(TAG, "handleNotificationIntent: forwarding operator tap → PWA ($pwaUrl)")
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(pwaUrl)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            })
            finish()  // the Director shows for a moment — close so Back doesn't return here
            return
        }

        // Legacy booking_confirm from system-generated plain notification tap
        if (extras.getString("type") == "booking_confirm") {
            val requestId    = extras.getString("requestId") ?: return
            val slotLabel    = extras.getString("slotLabel") ?: ""
            val attendeeName = extras.getString("attendeeName") ?: ""
            val eventTitle   = extras.getString("title") ?: ""
            Log.i(TAG, "handleNotificationIntent: booking_confirm for requestId=$requestId")
            // Navigate to Director so the booking card is visible
            navigateToNotifications()
            RupertFirebaseMessagingService.showBookingConfirmNotification(
                this, requestId, slotLabel, attendeeName, eventTitle
            )
        }
    }

    fun navigateToNotifications() {
        showFragment(NotificationsFragment(), "notifications")
    }

    // ── Top bar: hamburger menu + heartbeat ───────────────────────────────────

    private fun setupTopBar() {
        findViewById<ImageButton>(R.id.menuBtn)?.setOnClickListener { anchor -> showMainMenu(anchor) }
        startHeartbeat()
    }

    // All utility lives behind the hamburger (Home is a splash). Director = the admin
    // surface (insights/tick/sync); the PWA is the operator surface.
    private fun showMainMenu(anchor: View) {
        PopupMenu(this, anchor).apply {
            menu.add(0, MENU_DIRECTOR, 0, "Director")
            menu.add(0, MENU_NOTIFICATIONS, 1, "Notifications")
            menu.add(0, MENU_CHAT, 2, "Chat")
            menu.add(0, MENU_PWA, 3, "Open Dashboard (PWA)")
            setOnMenuItemClickListener { item ->
                when (item.itemId) {
                    MENU_DIRECTOR      -> { showFragment(DirectorFragment(), "director"); true }
                    MENU_NOTIFICATIONS -> { showFragment(NotificationsFragment(), "notifications"); true }
                    MENU_CHAT          -> { showFragment(ChatFragment(), "chat"); true }
                    MENU_PWA           -> { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(Config.WEB_APP_URL))); true }
                    else               -> false
                }
            }
            show()
        }
    }

    // A gentle pulse on the top-right dot — ambient "the bridge is alive" signal.
    // Detailed liveness (last tick, active/idle) lives in the Director view.
    private fun startHeartbeat() {
        val dot = findViewById<View>(R.id.heartbeatDot) ?: return
        dot.background?.setTint(android.graphics.Color.parseColor("#6FCF97"))
        dot.startAnimation(AlphaAnimation(1f, 0.3f).apply {
            duration = 850
            repeatMode = Animation.REVERSE
            repeatCount = Animation.INFINITE
        })
    }

    private fun showFragment(fragment: Fragment, tag: String) {
        val existing = supportFragmentManager.findFragmentByTag(tag)
        if (existing != null && existing.isVisible) return
        supportFragmentManager.beginTransaction()
            .replace(R.id.fragmentContainer, fragment, tag)
            .commit()
    }

    // ── Location permission ───────────────────────────────────────────────────

    private fun requestLocationPermission() {
        val fineGranted = ContextCompat.checkSelfPermission(
            this, Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED

        if (!fineGranted) {
            ActivityCompat.requestPermissions(
                this,
                arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION),
                REQUEST_LOCATION_PERM
            )
        } else {
            requestBackgroundLocationIfNeeded()
        }
    }

    private fun requestBackgroundLocationIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val bgGranted = ContextCompat.checkSelfPermission(
                this, Manifest.permission.ACCESS_BACKGROUND_LOCATION
            ) == PackageManager.PERMISSION_GRANTED
            if (!bgGranted) {
                ActivityCompat.requestPermissions(
                    this,
                    arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION),
                    REQUEST_LOCATION_PERM
                )
            }
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        when (requestCode) {
            REQUEST_LOCATION_PERM -> {
                val fineGranted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
                if (fineGranted) requestBackgroundLocationIfNeeded()
            }
            REQUEST_ACTIVITY_PERM -> {
                val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
                if (granted) registerActivityTransitions()
            }
        }
    }

    // ── Notification permission (Android 13+) ─────────────────────────────────

    private fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED
            ) {
                ActivityCompat.requestPermissions(
                    this,
                    arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                    REQUEST_NOTIFICATION_PERM
                )
            }
        }
    }

    // ── FCM token registration ────────────────────────────────────────────────

    private fun registerFcmToken() {
        TokenRegistration.enqueue(this)
    }

    // ── Samsung Health permissions ────────────────────────────────────────────

    private fun requestHealthPermissions() {
        lifecycleScope.launch { askForSamsungHealth(this@MainActivity) }
    }

    // ── Health Connect permissions ────────────────────────────────────────────

    private fun requestHealthConnectPermissions() {
        val status = HealthConnectClient.getSdkStatus(this)
        if (status != HealthConnectClient.SDK_AVAILABLE) {
            Log.w(TAG, "Health Connect not available (status=$status)")
            return
        }

        lifecycleScope.launch {
            try {
                val client  = HealthConnectClient.getOrCreate(this@MainActivity)
                val granted = client.permissionController.getGrantedPermissions()
                // Background read too, where offered: the periodic workers read in the background.
                val wanted  = HcBackground.withBackground(client, hcPermissions)
                if (granted.containsAll(wanted)) {
                    scheduleBodySync()
                } else {
                    requestHcPermissions.launch(wanted)
                }
            } catch (e: Exception) {
                Log.e(TAG, "HC permission check failed: ${e.message}", e)
            }
        }
    }

    // ── Activity Recognition ──────────────────────────────────────────────────

    private fun requestActivityRecognitionPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACTIVITY_RECOGNITION)
                == PackageManager.PERMISSION_GRANTED
            ) {
                registerActivityTransitions()
            } else {
                ActivityCompat.requestPermissions(
                    this,
                    arrayOf(Manifest.permission.ACTIVITY_RECOGNITION),
                    REQUEST_ACTIVITY_PERM
                )
            }
        } else {
            registerActivityTransitions()
        }
    }

    private fun registerActivityTransitions() {
        try {
            val request = com.google.android.gms.location.ActivityTransitionRequest(buildActivityTransitions())
            val intent = Intent(ActivityTransitionReceiver.ACTION).apply {
                setClass(this@MainActivity, ActivityTransitionReceiver::class.java)
            }
            val pi = PendingIntent.getBroadcast(
                this, 0, intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
            )
            com.google.android.gms.location.ActivityRecognition.getClient(this)
                .requestActivityTransitionUpdates(request, pi)
                .addOnSuccessListener { Log.i(TAG, "Activity transitions registered (STILL + IN_VEHICLE + WALKING + RUNNING + ON_BICYCLE)") }
                .addOnFailureListener { e -> Log.w(TAG, "Activity transition reg failed: ${e.message}") }
        } catch (e: Exception) {
            Log.w(TAG, "registerActivityTransitions: ${e.message}")
        }
    }

    private fun initLocationTracking() {
        // Restore existing geofence (no-op if already registered; covers app updates)
        LocationTracker.restoreGeofenceAfterBoot(this)

        // If no geofence exists yet (first ever install), seed one at current location
        if (LocationState.getActiveGeofence(this) == null &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED) {
            val cts = com.google.android.gms.tasks.CancellationTokenSource()
            @Suppress("MissingPermission")
            com.google.android.gms.location.LocationServices
                .getFusedLocationProviderClient(this)
                .getCurrentLocation(
                    com.google.android.gms.location.Priority.PRIORITY_BALANCED_POWER_ACCURACY,
                    cts.token
                )
                .addOnSuccessListener { loc ->
                    if (loc != null) {
                        Log.i(TAG, "initLocationTracking: seeding initial geofence at (${loc.latitude}, ${loc.longitude})")
                        LocationTracker.registerGeofence(this, loc.latitude, loc.longitude)
                    }
                }
                .addOnFailureListener { e ->
                    Log.w(TAG, "initLocationTracking: geofence seed failed: ${e.message}")
                }
        }

        // Start the adaptive location heartbeat WorkManager chain.
        // This is idempotent (REPLACE policy) — safe to call on every app open,
        // but the real value is that BootReceiver also calls this, so location
        // stays fresh whether or not the app is ever opened.
        LocationHeartbeatWorker.scheduleIfNeeded(this)
    }

    // ── Battery optimization ──────────────────────────────────────────────────

    private fun requestBatteryOptimizationExemption() {
        val pm = getSystemService(POWER_SERVICE) as PowerManager
        if (!pm.isIgnoringBatteryOptimizations(packageName)) {
            try {
                val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                    data = Uri.parse("package:$packageName")
                }
                startActivity(intent)
            } catch (e: Exception) {
                Log.w(TAG, "Battery optimization exemption request failed: ${e.message}")
            }
        }
    }

    // ── WorkManager ───────────────────────────────────────────────────────────

    private fun schedulePeriodicSync() {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()

        WorkManager.getInstance(this).enqueueUniquePeriodicWork(
            WORK_NAME_HEALTH,
            ExistingPeriodicWorkPolicy.UPDATE,
            PeriodicWorkRequestBuilder<HealthSyncWorker>(Config.SYNC_INTERVAL_MINUTES, TimeUnit.MINUTES)
                .setConstraints(constraints)
                .build()
        )
        Log.i(TAG, "Health sync scheduled every ${Config.SYNC_INTERVAL_MINUTES} min")
    }

    private fun schedulePrusaSync() {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.UNMETERED) // WiFi only — the printer is found by name on the home LAN, never over cellular
            .build()

        WorkManager.getInstance(this).enqueueUniquePeriodicWork(
            WORK_NAME_PRUSA,
            ExistingPeriodicWorkPolicy.UPDATE,
            PeriodicWorkRequestBuilder<PrusaSyncWorker>(Config.PRUSA_SYNC_INTERVAL_MINUTES, TimeUnit.MINUTES)
                .setConstraints(constraints)
                .build()
        )
        Log.i(TAG, "Prusa sync scheduled every ${Config.PRUSA_SYNC_INTERVAL_MINUTES} min")
    }

    private fun scheduleBodySync() {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()

        WorkManager.getInstance(this).enqueueUniquePeriodicWork(
            WORK_NAME_BODY,
            ExistingPeriodicWorkPolicy.UPDATE,
            PeriodicWorkRequestBuilder<BodySyncWorker>(Config.BODY_SYNC_INTERVAL_MINUTES, TimeUnit.MINUTES)
                .setConstraints(constraints)
                .build()
        )
        Log.i(TAG, "Health Connect body sync scheduled every ${Config.BODY_SYNC_INTERVAL_MINUTES} min")
    }
}
