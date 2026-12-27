package rupert.phone

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Duration
import java.time.Instant

class HcRangeReaderTest {
    private data class Rec(val id: String, val start: Instant, val end: Instant, val count: Long)

    private val t0 = Instant.parse("2015-01-01T17:00:00Z")
    private fun at(min: Long) = t0.plus(Duration.ofMinutes(min))

    // Health Connect's filter returns records overlapping [a, b). A zero-length record the client can't
    // parse makes any read that would return it throw.
    private fun store(records: List<Rec>, bad: List<Instant>): suspend (Instant, Instant) -> List<Rec> = { a, b ->
        if (bad.any { !it.isBefore(a) && it.isBefore(b) }) throw IllegalArgumentException("startTime must be before endTime.")
        records.filter { it.start.isBefore(b) && it.end.isAfter(a) }
    }

    private val records = (0L until 36 * 12).map { i -> Rec("r$i", at(i * 5), at(i * 5 + 5), 10) }

    @Test fun `no bad record reads everything in one call`() = runBlocking {
        var calls = 0
        val read = store(records, emptyList())
        val skipped = mutableListOf<Pair<Instant, Instant>>()
        val got = readSkippingUnreadable(at(0), at(36 * 60), Duration.ofMinutes(1), { a, b -> calls++; read(a, b) }, { it.id }, skipped)
        assertEquals(records.size, got.size)
        assertEquals(1, calls)
        assertTrue(skipped.isEmpty())
    }

    @Test fun `a bad record costs only the minute around it`() = runBlocking {
        val bad = at(20 * 60 + 2)   // inside record r240 (20:00-20:05 after t0)
        val skipped = mutableListOf<Pair<Instant, Instant>>()
        val got = readSkippingUnreadable(at(0), at(36 * 60), Duration.ofMinutes(1), store(records, listOf(bad)), { it.id }, skipped)
        assertEquals(1, skipped.size)
        val (a, b) = skipped[0]
        assertTrue(!bad.isBefore(a) && bad.isBefore(b))
        assertTrue(Duration.between(a, b) <= Duration.ofMinutes(1))
        // Every record is still read: r240 also overlaps the readable slices beside the bad minute.
        assertEquals(records.map { it.id }.toSet(), got.map { it.id }.toSet())
    }

    @Test fun `records crossing a split are kept once`() = runBlocking {
        val long = Rec("long", at(0), at(36 * 60), 500)
        val skipped = mutableListOf<Pair<Instant, Instant>>()
        val got = readSkippingUnreadable(at(0), at(36 * 60), Duration.ofMinutes(1), store(records + long, listOf(at(600))), { it.id }, skipped)
        assertEquals(1, got.count { it.id == "long" })
        assertEquals(records.size + 1, got.size)
    }

    @Test fun `two bad records are each skipped`() = runBlocking {
        val skipped = mutableListOf<Pair<Instant, Instant>>()
        readSkippingUnreadable(at(0), at(36 * 60), Duration.ofMinutes(1), store(records, listOf(at(100), at(1500))), { it.id }, skipped)
        assertEquals(2, skipped.size)
    }

    @Test(expected = SecurityException::class)
    fun `other errors still propagate`(): Unit = runBlocking {
        readSkippingUnreadable<Rec>(at(0), at(60), Duration.ofMinutes(1), { _, _ -> throw SecurityException("background read") }, { it.id }, mutableListOf())
        Unit
    }
}
