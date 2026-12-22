package app.yapiba

/**
 * Where a page the web view is about to open belongs. Yapiba's own pages stay. A sign-in provider
 * is reached from /login and may move between its own pages; any other link (one in a message, say)
 * goes to the real browser.
 */
object Navigation {
    enum class Where { HERE, BROWSER, NOWHERE }

    private val HANDED_ON = setOf("mailto", "tel", "sms", "geo")

    fun decide(origin: String, current: String?, next: String, redirect: Boolean): Where {
        if (!Address.isWeb(next)) {
            val scheme = next.substringBefore(':', "").lowercase()
            return if (scheme in HANDED_ON) Where.BROWSER else Where.NOWHERE
        }
        if (Address.sameOrigin(next, origin)) return Where.HERE
        // Sign-in is https only, apart from a provider run on this device.
        if (Address.normalise(next) == null) return Where.BROWSER
        if (redirect || current == null || !Address.sameOrigin(current, origin)) return Where.HERE
        val path = current.removePrefix(origin).substringBefore('?').substringBefore('#')
        return if (path == "/login" || path.startsWith("/login/")) Where.HERE else Where.BROWSER
    }
}
