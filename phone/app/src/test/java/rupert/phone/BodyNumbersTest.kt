package rupert.phone

import java.util.Locale
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

class BodyNumbersTest {
    private val own = Locale.getDefault()

    @After fun restore() = Locale.setDefault(own)

    @Test fun `a weight rounds the same on every phone`() {
        for (tag in listOf("en-US", "de-DE", "fr-FR", "pt-BR", "ar-EG", "hi-IN")) {
            Locale.setDefault(Locale.forLanguageTag(tag))
            assertEquals(tag, 81.65, rounded(81.6466, 2), 0.0)
            assertEquals(tag, 180.0, rounded(180.0049, 1), 0.0)
            assertEquals(tag, 21.4, rounded(21.35001, 1), 0.0)
        }
    }
}
