package app.yapiba

import java.net.URI

/** The one Yapiba this app talks to, as an origin: scheme, host and port. */
object Address {
    private val LOCAL = setOf("localhost", "127.0.0.1", "10.0.2.2")

    /** What the owner typed, as an origin, or null if it can't be used. */
    fun normalise(typed: String): String? {
        val text = typed.trim()
        if (text.isEmpty()) return null
        val uri = parse(if ("://" in text) text else "https://$text") ?: return null
        val origin = originOf(uri) ?: return null
        val plain = origin.startsWith("http://")
        return if (plain && uri.host.lowercase() !in LOCAL) null else origin
    }

    fun sameOrigin(url: String, origin: String): Boolean =
        parse(url)?.let(::originOf) == origin

    /** A path on our own server as a full address; anything that could lead elsewhere is refused. */
    fun resolve(origin: String, path: String?): String? {
        if (path == null || !path.startsWith("/") || path.startsWith("//") || '\\' in path) return null
        val url = origin + path
        return if (sameOrigin(url, origin)) url else null
    }

    fun isWeb(url: String): Boolean =
        parse(url)?.scheme?.lowercase().let { it == "http" || it == "https" }

    private fun parse(text: String): URI? = runCatching { URI(text) }.getOrNull()

    private fun originOf(uri: URI): String? {
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.lowercase() ?: return null
        if (scheme != "http" && scheme != "https") return null
        if (uri.rawUserInfo != null) return null
        val usual = if (scheme == "https") 443 else 80
        val port = if (uri.port == -1 || uri.port == usual) "" else ":${uri.port}"
        return "$scheme://$host$port"
    }
}
