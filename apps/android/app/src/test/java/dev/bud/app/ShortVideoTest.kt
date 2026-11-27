package dev.bud.app

import org.junit.Assert.*
import org.junit.Test
import org.json.JSONArray
import org.json.JSONObject

class ShortVideoTest {
    @Test fun viewerSignalsDoNotMatchRegularVideosOrMessages() {
        for ((feature, pkg) in ShortVideo.packages) {
            assertFalse(ShortVideo.matches(feature, pkg, { false }, { false }))
            assertFalse(ShortVideo.matches(feature, "other.app", { true }, { true }))
        }
        assertTrue(ShortVideo.matches("youtube_shorts", "com.google.android.youtube", { it == "reel_recycler" }, { false }))
        assertFalse(ShortVideo.matches("youtube_shorts", "com.google.android.youtube", { it == "player_view" }, { false }))
        assertFalse(ShortVideo.matches("instagram_reels", "com.instagram.android", { it == "clips_viewer_view_pager" }, { false }))
        assertTrue(ShortVideo.matches("instagram_reels", "com.instagram.android", { true }, { false }))
        assertTrue(ShortVideo.matches("facebook_reels", "com.facebook.katana", { false }, { it == "Reels tab details" }))
        assertFalse(ShortVideo.matches("facebook_reels", "com.facebook.katana", { false }, { it == "Reels" }))
    }

    @Test fun policyRejectsFeaturesAttachedToTheWrongApp() {
        fun session(pkg: String) = JSONObject("""{
            "id":"s","locked":true,"deviceIds":["phone"],"timeZone":"UTC",
            "startsAt":"2026-10-19T00:00:00Z","endsAt":"2026-10-20T00:00:00Z",
            "rules":[{"kind":"android_feature","packageId":"$pkg","feature":"youtube_shorts"}]
        }""")
        assertEquals(1, Policy.parseSessions(JSONArray().put(session("com.google.android.youtube")), "phone").size)
        assertThrows(IllegalArgumentException::class.java) {
            Policy.parseSessions(JSONArray().put(session("com.instagram.android")), "phone")
        }
    }
}
