package dev.bud.app

import java.net.URI
import java.net.URLDecoder
import org.json.JSONObject

/** Website rules on Android, matched against what a browser's address bar shows. */
object WebRules {
    /** Address bar view IDs of supported browsers. Other browsers are not covered. */
    val addressBars =
        mapOf(
            "com.android.chrome" to "url_bar",
            "com.chrome.beta" to "url_bar",
            "com.chrome.dev" to "url_bar",
            "com.chrome.canary" to "url_bar",
            "com.brave.browser" to "url_bar",
            "com.microsoft.emmx" to "url_bar",
            "com.vivaldi.browser" to "url_bar",
            "com.sec.android.app.sbrowser" to "location_bar_edit_text",
            "org.mozilla.firefox" to "mozac_browser_toolbar_url_view",
            "com.opera.browser" to "url_field",
            "com.duckduckgo.mobile.android" to "omnibarTextInput",
        )

    /**
     * Address bars usually hide the scheme ("example.com/page"). Text with spaces is a search
     * being typed, not a page. A bar that shows only the host cannot match a path rule.
     */
    fun matching(addressBar: String, rules: List<JSONObject>): JSONObject? {
        val text = addressBar.trim()
        if (text.isEmpty() || text.any { it.isWhitespace() }) return null
        val uri =
            try {
                URI(if (Regex("^[a-zA-Z][a-zA-Z0-9+.-]*://").containsMatchIn(text)) text else "https://$text")
            } catch (_: Exception) {
                return null
            }
        if (uri.scheme?.lowercase() !in setOf("http", "https")) return null
        val host = uri.host?.lowercase()?.trimEnd('.') ?: return null
        val path =
            try {
                URLDecoder.decode(uri.rawPath ?: "", "UTF-8")
            } catch (_: Exception) {
                uri.rawPath ?: ""
            }
        return rules.firstOrNull { rule ->
            val kind = rule.optString("kind")
            if (kind != "web_domain" && kind != "web_path") return@firstOrNull false
            val target = rule.optString("domain").lowercase()
            val subdomains = rule.optBoolean("includeSubdomains", true)
            if (host != target && !(subdomains && host.endsWith(".$target")))
                return@firstOrNull false
            if (kind == "web_domain") return@firstOrNull true
            val prefix = rule.optString("pathPrefix").trimEnd('/').ifEmpty { "/" }
            prefix == "/" || path == prefix || path.startsWith("$prefix/")
        }
    }
}
