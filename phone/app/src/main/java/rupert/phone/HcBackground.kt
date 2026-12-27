@file:OptIn(ExperimentalFeatureAvailabilityApi::class)

package rupert.phone

import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.HealthConnectFeatures
import androidx.health.connect.client.feature.ExperimentalFeatureAvailabilityApi
import androidx.health.connect.client.permission.HealthPermission

/**
 * Health Connect's background read. Without it, a read made while the app is in the
 * background throws SecurityException "… from other applications" for every record type: the
 * ring's steps, sleep, heart rate, the scale's weight. The FCM sync runs as a foreground service and
 * could read; the 30-minute periodic HealthSyncWorker and BodySyncWorker ran in the background and
 * got nothing, every run, so the app had no working fallback when a push did not arrive.
 */
object HcBackground {
    const val PERMISSION = HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND

    /** Whether this phone's Health Connect offers background reads at all. */
    fun available(client: HealthConnectClient): Boolean =
        client.features.getFeatureStatus(HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_IN_BACKGROUND) ==
            HealthConnectFeatures.FEATURE_STATUS_AVAILABLE

    /** The permissions to ask for: the record types, plus background read where the phone offers it. */
    fun withBackground(client: HealthConnectClient, base: Set<String>): Set<String> =
        if (available(client)) base + PERMISSION else base

    /** "granted", "not_granted" or "unavailable": sent in the sync diagnostics so Life can see it. */
    suspend fun status(context: Context): String = try {
        if (HealthConnectClient.getSdkStatus(context) != HealthConnectClient.SDK_AVAILABLE) "unavailable"
        else {
            val client = HealthConnectClient.getOrCreate(context)
            when {
                !available(client) -> "unavailable"
                PERMISSION in client.permissionController.getGrantedPermissions() -> "granted"
                else -> "not_granted"
            }
        }
    } catch (e: Exception) {
        "unknown: ${e.javaClass.simpleName}"
    }
}
