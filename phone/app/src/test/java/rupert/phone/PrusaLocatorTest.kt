package rupert.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.net.InetAddress

class PrusaLocatorTest {
    private val v4 = InetAddress.getByAddress(byteArrayOf(192.toByte(), 0, 2, 10))
    private val v6 = InetAddress.getByAddress(ByteArray(16).also { it[0] = 0xfe.toByte(); it[1] = 0x80.toByte(); it[15] = 1 })
    private val host = "example-printer.local"

    @Test fun `the URL names the printer, never an address`() {
        assertEquals("http://example-printer.local", prusaBaseUrl(80, host))
        assertEquals("http://example-printer.local:8080", prusaBaseUrl(8080, host))
    }

    @Test fun `IPv4 is preferred over a link-local IPv6 address`() {
        assertEquals(v4, pickAddress(listOf(v6, v4)))
        assertEquals(v6, pickAddress(listOf(v6)))
        assertNull(pickAddress(emptyList()))
    }

    @Test fun `the printer's name resolves to the address found, whatever it is`() {
        assertEquals(listOf(v4), PrusaDns(v4, host).lookup("example-printer.local"))
        assertEquals(listOf(v4), PrusaDns(v4, host).lookup("EXAMPLE-PRINTER.local"))
    }

    // The cleartext exception must name the same host the URL uses, or Android blocks every printer read.
    @Test fun `the cleartext exception is the printer's name and nothing else, and there is none without a printer`() {
        val xml = File("build/generated/res/${BuildConfig.BUILD_TYPE}NetworkConfig/xml/network_security_config.xml").readText()
        val domains = Regex("<domain[^>]*>([^<]+)</domain>").findAll(xml).map { it.groupValues[1].trim() }.toList()
        assertEquals(if (PRUSA_NAME.isEmpty()) emptyList() else listOf(PRUSA_HOSTNAME), domains)
        assertEquals(PRUSA_NAME.isNotEmpty(), xml.contains("cleartextTrafficPermitted"))
    }

    // The lookup's multicast lock throws without this permission, and every printer sync would fail.
    @Test fun `the app may hold a multicast lock`() {
        val manifest = File("src/main/AndroidManifest.xml").readText()
        assertTrue(manifest.contains("\"android.permission.CHANGE_WIFI_MULTICAST_STATE\""))
    }
}
