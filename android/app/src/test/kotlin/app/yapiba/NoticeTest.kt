package app.yapiba

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class NoticeTest {
    private fun parse(text: String) = Notice.parse(text.toByteArray())

    @Test
    fun readsAPush() = assertEquals(
        Notice("Sam", "Hello", "/thread/1", "chat-1", 1_800_000_000_000),
        parse("""{"title":"Sam","body":"Hello","url":"/thread/1","tag":"chat-1","at":1800000000000}"""),
    )

    @Test
    fun aPushItCannotReadStillSaysSomethingArrived() {
        val notice = parse("not json")
        assertNull(notice.title)
        assertNull(notice.path)
        assertEquals("yapiba", notice.tag)
    }
}
