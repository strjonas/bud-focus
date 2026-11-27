package dev.bud.app

/** Viewer signals adapted from Curbox; see THIRD_PARTY_NOTICES.md.
 * Match the viewer, never the navigation tab or a video recommendation.
 * Predicates must report only nodes currently visible on screen.
 */
object ShortVideo {
    val packages = mapOf(
        "instagram_reels" to "com.instagram.android",
        "youtube_shorts" to "com.google.android.youtube",
        "facebook_reels" to "com.facebook.katana",
    )

    fun label(feature: String) = when (feature) {
        "youtube_shorts" -> "YouTube Shorts"
        "facebook_reels" -> "Facebook Reels"
        else -> "Instagram Reels"
    }

    fun matches(feature: String, pkg: String, visibleId: (String) -> Boolean,
                visibleDescription: (String) -> Boolean): Boolean {
        if (packages[feature] != pkg) return false
        return when (feature) {
            "instagram_reels" -> visibleId("clips_viewer_view_pager") && visibleId("clips_ufi_component")
            "youtube_shorts" -> visibleId("reel_recycler")
            // Facebook exposes this accessibility description rather than a stable resource ID.
            // It is release/language dependent; do not match a generic "Reels" tab label.
            "facebook_reels" -> visibleDescription("Reels tab details")
            else -> false
        }
    }
}
