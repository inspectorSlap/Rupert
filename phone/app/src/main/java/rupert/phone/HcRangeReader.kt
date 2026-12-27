package rupert.phone

import java.time.Duration
import java.time.Instant

/**
 * Reads [start, end) with [read], skipping only the part of the range that can't be read.
 *
 * Why: Health Connect once accepted a StepsRecord whose start and end were the same instant (the
 * platform allows start == end), but the Jetpack client rejects it on read ("startTime must be before
 * endTime"). One such record made every step read that covered it throw, so no phone steps reached Life for
 * the rest of the day and the next morning's wake couldn't fire.
 *
 * When a read throws IllegalArgumentException, the range is halved and each half read again, down to
 * [minSlice]; a slice that still fails at that width is skipped and added to [skipped]. Records returned by
 * two slices (one crossing a boundary) are kept once, by [id]. Any other exception propagates, as before.
 */
suspend fun <T> readSkippingUnreadable(
    start: Instant,
    end: Instant,
    minSlice: Duration,
    read: suspend (Instant, Instant) -> List<T>,
    id: (T) -> String,
    skipped: MutableList<Pair<Instant, Instant>>,
): List<T> {
    val out = linkedMapOf<String, T>()
    suspend fun go(a: Instant, b: Instant) {
        try {
            read(a, b).forEach { out.putIfAbsent(id(it), it) }
        } catch (e: IllegalArgumentException) {
            val span = Duration.between(a, b)
            if (span <= minSlice) { skipped.add(a to b); return }
            val mid = a.plus(span.dividedBy(2))
            go(a, mid)
            go(mid, b)
        }
    }
    go(start, end)
    return out.values.toList()
}
