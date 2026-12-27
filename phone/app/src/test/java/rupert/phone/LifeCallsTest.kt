package rupert.phone

import androidx.work.ListenableWorker.Result
import com.google.gson.JsonParser
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import kotlin.concurrent.thread

/** The two calls Life takes in place of writes to its database: registerDevice and completeSync. */
class LifeCallsTest {
    private class Request(val line: String, val headers: Map<String, String>, val body: String)

    /** Runs [call] against a small web server on this computer, and returns what it was sent. */
    private fun sent(status: String, extra: String = "", call: (String) -> Unit): Request {
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
            server.soTimeout = 10_000
            lateinit var request: Request
            val answering = thread {
                server.accept().use { socket ->
                    val input = socket.getInputStream()
                    fun line(): String = buildString {
                        while (true) { val c = input.read(); if (c < 0 || c == '\n'.code) break; if (c != '\r'.code) append(c.toChar()) }
                    }
                    val first = line()
                    val headers = generateSequence { line().ifEmpty { null } }
                        .associate { it.substringBefore(':').lowercase() to it.substringAfter(':').trim() }
                    val length = headers["content-length"]!!.toInt()
                    val body = ByteArray(length).also { b -> var n = 0; while (n < length) n += input.read(b, n, length - n) }
                    request = Request(first, headers, String(body))
                    socket.getOutputStream().write("HTTP/1.1 $status\r\n${extra}Content-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
                }
            }
            call("http://127.0.0.1:${server.localPort}")
            answering.join(10_000)
            return request
        }
    }

    @Test fun `registerDevice carries the token, the model and the secret`() {
        val request = sent("204 No Content") { life ->
            assertEquals(204, postToLife("registerDevice", TokenRegistration.body("a-token", "A phone"), life, "a-secret"))
        }
        assertEquals("POST /registerDevice HTTP/1.1", request.line)
        assertEquals("Bearer a-secret", request.headers["authorization"])
        assertEquals("application/json", request.headers["content-type"])
        assertEquals(JsonParser.parseString("""{"fcmToken":"a-token","deviceModel":"A phone"}"""), JsonParser.parseString(request.body))
    }

    @Test fun `the token is sent again only when another try can help`() {
        assertEquals(Result.success(), TokenRegistration.outcome(204))
        for (refused in listOf(400, 401, 403)) assertEquals(Result.failure(), TokenRegistration.outcome(refused))
        for (passing in listOf(302, 404, 429, 500, 503)) assertEquals(Result.retry(), TokenRegistration.outcome(passing))
    }

    @Test fun `completeSync says how each source went`() {
        val sources = mapOf(
            "health" to SyncOutcome.Success("sleep=1").toReport(),
            "body" to SyncOutcome.Skipped("no weight records").toReport(),
            "prusa" to SyncOutcome.Failed("no answer").toReport(),
        )
        val request = sent("204 No Content") { life ->
            runBlocking { completeSync(sources, hadError = true) { function, body -> postToLife(function, body, life, "a-secret") } }
        }
        assertEquals("POST /completeSync HTTP/1.1", request.line)
        assertEquals("Bearer a-secret", request.headers["authorization"])
        assertEquals(JsonParser.parseString("""{"hadError":true,"sources":{
            "health":{"status":"ok","detail":"sleep=1"},
            "body":{"status":"skipped","reason":"no weight records"},
            "prusa":{"status":"error","error":"no answer"}}}"""), JsonParser.parseString(request.body))
    }

    @Test fun `a refused or failed completeSync throws, so the sync is tried again`() {
        for (status in listOf(302, 400, 401, 500)) {
            val e = assertThrows(IOException::class.java) { runBlocking { completeSync(emptyMap(), false) { _, _ -> status } } }
            assertTrue(e.message!!.contains("$status"))
        }
    }

    @Test fun `a redirect is not followed, so the secret stays with Life`() {
        sent("302 Found", "Location: http://127.0.0.1:1/elsewhere\r\n") { life ->
            assertEquals(302, postToLife("completeSync", emptyMap(), life, "a-secret"))
        }
    }
}
