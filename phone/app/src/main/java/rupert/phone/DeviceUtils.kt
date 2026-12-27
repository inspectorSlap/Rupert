package rupert.phone

import java.security.MessageDigest

fun deviceId(): String {
    val serial = try {
        @Suppress("DEPRECATION")
        android.os.Build.SERIAL
    } catch (_: SecurityException) {
        "unknown-${android.os.Build.MODEL}"
    }
    return MessageDigest.getInstance("SHA-256")
        .digest(serial.toByteArray())
        .joinToString("") { "%02x".format(it) }
        .take(16)
}
