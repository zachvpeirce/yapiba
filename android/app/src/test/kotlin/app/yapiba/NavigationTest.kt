package app.yapiba

import app.yapiba.Navigation.Where
import org.junit.Assert.assertEquals
import org.junit.Test

class NavigationTest {
    private val home = "https://yap.example"
    private val provider = "https://id.example/authorize"

    private fun decide(current: String?, next: String, redirect: Boolean = false) =
        Navigation.decide(home, current, next, redirect)

    @Test
    fun ownPagesStay() = assertEquals(Where.HERE, decide("$home/tasks", "$home/people"))

    @Test
    fun signInReachesTheProviderAndComesBack() {
        assertEquals(Where.HERE, decide("$home/login", provider))
        assertEquals(Where.HERE, decide(provider, "https://id.example/password"))
        assertEquals(Where.HERE, decide(provider, "$home/api/auth/callback/oidc", redirect = true))
    }

    @Test
    fun aLinkInAMessageLeavesTheApp() {
        assertEquals(Where.BROWSER, decide("$home/thread/1", "https://other.example/"))
        assertEquals(Where.BROWSER, decide("$home/thread/login", "https://other.example/"))
        assertEquals(Where.BROWSER, decide("$home/login", "http://other.example/"))
        assertEquals(Where.BROWSER, decide("$home/thread/1", "tel:+15550100"))
    }

    @Test
    fun otherSchemesAreDropped() {
        for (next in listOf("intent://x", "file:///etc/hosts", "javascript:alert(1)")) {
            assertEquals(Where.NOWHERE, decide("$home/thread/1", next))
        }
    }
}
