package app.yapiba

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PushTest {
    private val answer = JSONObject("""{"publicKey":"k","devices":[{"id":"a1"},{"id":"b2"}]}""")

    @Test
    fun knowsWhetherTheServerStillHasThisDevice() {
        assertTrue(Push.listed(answer, "b2"))
        assertFalse(Push.listed(answer, "c3"))
    }

    @Test
    fun asksOnlyWhenThereIsAChoiceToMake() {
        val both = listOf("app.yapiba", "io.heckel.ntfy")
        assertEquals("app.yapiba", Push.only(listOf("app.yapiba"), null))
        assertEquals("io.heckel.ntfy", Push.only(both, "io.heckel.ntfy"))
        assertEquals(null, Push.only(both, null))
        // One that has since been removed from the phone is not kept.
        assertEquals(null, Push.only(both, "gone.app"))
    }
}
