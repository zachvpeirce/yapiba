package app.yapiba

import org.json.JSONObject

/**
 * One notification, from a push: the server's `PushMessage`, {"title", "body", "url", "tag", "at"}.
 * `url` is a path on the server; `tag` is the same for one chat, so a newer notice replaces the
 * older; `at` is when it was said, in milliseconds.
 */
data class Notice(
    val title: String?,
    val body: String?,
    val path: String?,
    val tag: String,
    val at: Long? = null,
) {
    companion object {
        fun parse(payload: ByteArray): Notice {
            val json = runCatching { JSONObject(String(payload, Charsets.UTF_8)) }.getOrNull()
            fun field(name: String) = (json?.opt(name) as? String)?.takeIf(String::isNotBlank)
            val path = field("url")
            val at = (json?.opt("at") as? Number)?.toLong()?.takeIf { it > 0 }
            return Notice(field("title"), field("body"), path, field("tag") ?: path ?: "yapiba", at)
        }
    }
}
