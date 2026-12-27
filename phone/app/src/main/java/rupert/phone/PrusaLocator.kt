package rupert.phone

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.util.Log
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Dns
import java.net.Inet4Address
import java.net.InetAddress
import java.util.concurrent.Executor

// The printer is found by its name on the home network, never by a fixed address: a router can give it
// a new one, and every sync after that would be a silent "unreachable".
// PrusaLink advertises itself over mDNS as `_prusalink._tcp`, instance name = the printer's hostname.
const val PRUSA_NAME = BuildConfig.PRINTER_NAME
const val PRUSA_SERVICE_TYPE = "_prusalink._tcp."
// The URL names the printer by this host, so the cleartext exception (network_security_config.xml, which
// the build writes) is scoped to a name, and PrusaDns answers it with the address the lookup found.
const val PRUSA_HOSTNAME = "$PRUSA_NAME.local"

private const val TAG = "RupertAI"
private const val LOOKUP_TIMEOUT_MS = 10_000L

data class PrusaAddress(val address: InetAddress, val port: Int)

/** The base URL for the printer once found: always by name, the port as advertised. */
fun prusaBaseUrl(port: Int, host: String = PRUSA_HOSTNAME): String = if (port == 80) "http://$host" else "http://$host:$port"

/** PrusaLink on the LAN is reached over IPv4; an advertised IPv6 link-local address is a last resort. */
fun pickAddress(addresses: List<InetAddress>): InetAddress? =
    addresses.firstOrNull { it is Inet4Address } ?: addresses.firstOrNull()

/** OkHttp resolves the printer's name to the address the lookup found, and every other name as usual. */
class PrusaDns(private val printer: InetAddress, private val host: String = PRUSA_HOSTNAME) : Dns {
    override fun lookup(hostname: String): List<InetAddress> =
        if (hostname.equals(host, ignoreCase = true)) listOf(printer) else Dns.SYSTEM.lookup(hostname)
}

/**
 * Looks the printer up by name on the current network. Null when no PrusaLink service named
 * [PRUSA_NAME] answers within the timeout (not home, printer off, or renamed).
 *
 * The printer answers by multicast, which Android drops while the screen is off unless an app holds a
 * multicast lock. NsdManager holds one only for an app in use, so a background sync holds its own.
 */
suspend fun findPrinter(context: Context): PrusaAddress? {
    val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
    val multicast = wifi.createMulticastLock("PrusaLocator").apply { setReferenceCounted(false) }
    multicast.acquire()
    return try {
        lookUpPrinter(context)
    } finally {
        multicast.release()
    }
}

private suspend fun lookUpPrinter(context: Context): PrusaAddress? {
    val nsd = context.getSystemService(Context.NSD_SERVICE) as NsdManager
    val found = CompletableDeferred<NsdServiceInfo>()
    val listener = object : NsdManager.DiscoveryListener {
        override fun onServiceFound(info: NsdServiceInfo) {
            if (info.serviceName.equals(PRUSA_NAME, ignoreCase = true)) found.complete(info)
        }
        override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
            Log.w(TAG, "PrusaLocator: discovery failed to start ($errorCode)")
            found.completeExceptionally(IllegalStateException("discovery failed to start ($errorCode)"))
        }
        override fun onDiscoveryStarted(serviceType: String) {}
        override fun onDiscoveryStopped(serviceType: String) {}
        override fun onServiceLost(info: NsdServiceInfo) {}
        override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
    }
    nsd.discoverServices(PRUSA_SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
    val service = try {
        withTimeoutOrNull(LOOKUP_TIMEOUT_MS) { runCatching { found.await() }.getOrNull() }
    } finally {
        runCatching { nsd.stopServiceDiscovery(listener) }
    }
    if (service == null) return null
    return withTimeoutOrNull(LOOKUP_TIMEOUT_MS) { resolve(nsd, service) }
}

private suspend fun resolve(nsd: NsdManager, service: NsdServiceInfo): PrusaAddress? {
    val done = CompletableDeferred<PrusaAddress?>()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        // Callbacks run on Android's own thread, with no executor of ours to shut down: unregistering sends one more
        // callback (onServiceInfoCallbackUnregistered), and a stopped executor rejects it, which killed the whole app.
        val executor = Executor { it.run() }
        val callback = object : NsdManager.ServiceInfoCallback {
            override fun onServiceUpdated(info: NsdServiceInfo) {
                done.complete(pickAddress(info.hostAddresses)?.let { PrusaAddress(it, info.port) })
            }
            override fun onServiceInfoCallbackRegistrationFailed(errorCode: Int) {
                Log.w(TAG, "PrusaLocator: resolve failed ($errorCode)")
                done.complete(null)
            }
            override fun onServiceLost() {}
            override fun onServiceInfoCallbackUnregistered() {}
        }
        nsd.registerServiceInfoCallback(service, executor, callback)
        try {
            return done.await()
        } finally {
            runCatching { nsd.unregisterServiceInfoCallback(callback) }
        }
    }
    @Suppress("DEPRECATION")
    nsd.resolveService(service, object : NsdManager.ResolveListener {
        override fun onServiceResolved(info: NsdServiceInfo) {
            @Suppress("DEPRECATION")
            done.complete(info.host?.let { PrusaAddress(it, info.port) })
        }
        override fun onResolveFailed(info: NsdServiceInfo, errorCode: Int) {
            Log.w(TAG, "PrusaLocator: resolve failed ($errorCode)")
            done.complete(null)
        }
    })
    return done.await()
}
