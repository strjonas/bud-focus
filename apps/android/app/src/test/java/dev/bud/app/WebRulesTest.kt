package dev.bud.app

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class WebRulesTest {
    private val domain = JSONObject().put("kind", "web_domain").put("domain", "tiktok.com").put("includeSubdomains", true)
    private val reels =
        JSONObject().put("kind", "web_path").put("domain", "instagram.com").put("pathPrefix", "/reels").put("includeSubdomains", true)
    private val rules = listOf(domain, reels)

    @Test
    fun matchesAddressBarTextWithoutScheme() {
        assertSame(domain, WebRules.matching("tiktok.com", rules))
        assertSame(domain, WebRules.matching("www.tiktok.com/@someone", rules))
        assertSame(domain, WebRules.matching("https://m.TikTok.com/foryou", rules))
    }

    @Test
    fun matchesPathsOnlyWhenVisible() {
        assertSame(reels, WebRules.matching("instagram.com/reels/abc", rules))
        assertSame(reels, WebRules.matching("www.instagram.com/reels", rules))
        assertNull(WebRules.matching("instagram.com/direct/inbox", rules))
        assertNull(WebRules.matching("instagram.com/reelsfoo", rules))
        // A bar that shows only the host cannot reveal a path.
        assertNull(WebRules.matching("instagram.com", rules))
    }

    @Test
    fun ignoresSearchesLookalikesAndOtherSchemes() {
        assertNull(WebRules.matching("tiktok dances", rules))
        assertNull(WebRules.matching("nottiktok.com", rules))
        assertNull(WebRules.matching("tiktok.com.evil.example", rules))
        assertNull(WebRules.matching("chrome://settings", rules))
        assertNull(WebRules.matching("", rules))
    }

    @Test
    fun respectsExactDomainRules() {
        val exact = JSONObject().put("kind", "web_domain").put("domain", "example.com").put("includeSubdomains", false)
        assertSame(exact, WebRules.matching("example.com/page", listOf(exact)))
        assertNull(WebRules.matching("sub.example.com", listOf(exact)))
    }
}
