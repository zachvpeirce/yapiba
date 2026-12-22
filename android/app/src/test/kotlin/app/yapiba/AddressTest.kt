package app.yapiba

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AddressTest {
    private val home = "https://yap.example"

    @Test
    fun keepsOnlyTheOrigin() {
        assertEquals(home, Address.normalise(" Yap.Example/tasks?a=1 "))
        assertEquals(home, Address.normalise("https://yap.example:443/"))
        assertEquals("http://localhost:5201", Address.normalise("http://localhost:5201/"))
    }

    @Test
    fun refusesPlainHttpElsewhereAndOddAddresses() {
        for (typed in listOf("", "http://yap.example", "ftp://yap.example", "https://a@yap.example", "http://192.168.1.5:5201")) {
            assertNull(typed, Address.normalise(typed))
        }
    }

    @Test
    fun resolvesOnlyPathsOnOurOwnServer() {
        assertEquals("$home/thread/1", Address.resolve(home, "/thread/1"))
        for (path in listOf(null, "thread/1", "//evil.example", "https://evil.example", "/\\evil.example")) {
            assertNull(path, Address.resolve(home, path))
        }
    }
}
