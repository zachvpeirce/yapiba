package app.yapiba

import org.json.JSONObject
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
}
