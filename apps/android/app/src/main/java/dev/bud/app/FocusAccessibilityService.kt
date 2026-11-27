package dev.bud.app

import android.accessibilityservice.AccessibilityService
import android.graphics.Rect
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

class FocusAccessibilityService: AccessibilityService() {
    companion object { @Volatile var current: FocusAccessibilityService? = null; private set }
    private val handler = Handler(Looper.getMainLooper())
    private var lastBlockedAt = 0L
    private var sessions: List<Policy.Session> = emptyList()
    private val boundaryTick = Runnable { requestCheck() }
    private val screenTick = Runnable { checkScreen() }
    override fun onServiceConnected() {
        current = this
        requestCheck()
        Sync.scheduleBoundaries(this)
        Sync.enqueue(this)
    }
    override fun onAccessibilityEvent(event: AccessibilityEvent?) { checkScreen() }
    fun requestCheck() { handler.post {
        sessions = try { Store(this).sessions() } catch (_: Exception) { sessions }
        checkScreen()
        handler.removeCallbacks(boundaryTick)
        val now = System.currentTimeMillis()
        sessions.flatMap { Policy.boundaries(it) }.filter { it > now }.minOrNull()?.let {
            handler.postDelayed(boundaryTick,it-now)
        }
    } }
    private fun visible(node: AccessibilityNodeInfo): Boolean {
        val bounds = Rect(); node.getBoundsInScreen(bounds)
        val screen = resources.displayMetrics
        return node.isVisibleToUser && bounds.right > 0 && bounds.bottom > 0 && bounds.left < screen.widthPixels && bounds.top < screen.heightPixels
    }
    private fun shortVideo(root: AccessibilityNodeInfo, pkg: String, feature: String): Boolean {
        return ShortVideo.matches(feature, pkg,
            { id -> root.findAccessibilityNodeInfosByViewId("$pkg:id/$id").any { visible(it) } },
            { description ->
                // Bounded, local-only traversal; no screen content is stored or uploaded.
                val pending = java.util.ArrayDeque<AccessibilityNodeInfo>()
                pending.add(root)
                var found = false
                var visited = 0
                while (pending.isNotEmpty() && visited++ < 2048) {
                    val node = pending.removeFirst()
                    if (node.contentDescription?.toString() == description && visible(node)) {
                        found = true
                        break
                    }
                    for (i in 0 until node.childCount) node.getChild(i)?.let { pending.add(it) }
                }
                found
            })
    }
    /** The page a supported browser shows, or null while the user is typing in its address bar. */
    private fun addressBar(root: AccessibilityNodeInfo, pkg: String): String? {
        val id = WebRules.addressBars[pkg] ?: return null
        val bar = root.findAccessibilityNodeInfosByViewId("$pkg:id/$id").firstOrNull { visible(it) } ?: return null
        if (bar.isFocused) return null
        return bar.text?.toString()
    }
    private fun checkScreen() {
        val now = System.currentTimeMillis()
        handler.removeCallbacks(screenTick)
        if (now - lastBlockedAt < 700) {
            // A quick return to the viewer must not fall through the debounce.
            handler.postDelayed(screenTick, 700 - (now - lastBlockedAt))
            return
        }
        val root = rootInActiveWindow ?: return
        val pkg = root.packageName?.toString() ?: return
        val active = Policy.activeRules(sessions, now)
        if (active.any { it.optString("packageId") == pkg } ||
            (pkg in WebRules.addressBars && active.any { it.optString("kind") in listOf("web_domain", "web_path") })) {
            // Viewers may finish loading or change while producing no new
            // accessibility event. Recheck only a currently targeted app/browser.
            handler.postDelayed(screenTick, 700)
        }
        val page = addressBar(root, pkg)
        val matches = { r: org.json.JSONObject -> (r.optString("packageId") == pkg && (r.optString("kind") == "android_app" ||
            (r.optString("kind") == "android_feature" && shortVideo(root,pkg,r.optString("feature"))))) ||
            (page != null && WebRules.matching(page, listOf(r)) != null) }
        // The commitment and rule that block this screen, unless opened briefly.
        val hits = sessions.flatMap { s -> Policy.activeRules(listOf(s), now).filter(matches).map { s to it } }
        val quick = Policy.permittedQuick(hits.map { it.second })
            ?.takeIf { hits.map { Policy.key(it.second) }.distinct().size == 1 }
        val effective = hits.map { (s, r) ->
            val copy = org.json.JSONObject(r.toString()).apply {
                remove("quick"); if (quick != null) put("quick", quick)
            }
            s to copy
        }
        val hit = effective.filter { (_, r) -> !QuickOpen.isOpen(this, r, now) }
            .maxByOrNull { it.first.end } ?: return
        lastBlockedAt = now
        val (holding, rule) = hit
        val target = if (page != null) page.substringBefore('/') else try {
            packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString()
        } catch (_: Exception) { null }
        try { startActivity(
            android.content.Intent(this, BlockActivity::class.java)
                .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK or android.content.Intent.FLAG_ACTIVITY_CLEAR_TOP)
                .putExtra("goal", holding.raw.optString("goal").ifEmpty { holding.raw.optString("profileName", "Focus") })
                .putExtra("until", holding.end)
                .putExtra("key", Policy.key(rule))
                .putExtra("target", target)
                .putExtra("quickMinutes", quick?.optInt("minutes") ?: 0)
                .putExtra("quickCooldown", quick?.optInt("cooldown") ?: 0)
        ) } catch (_: Exception) {
            // Without the block screen, still leave the blocked app.
            performGlobalAction(GLOBAL_ACTION_HOME)
        }
    }
    /** Re-check when a quick opening ends, even if the screen does not change. */
    fun checkAt(at: Long) { handler.postDelayed({ requestCheck() }, maxOf(0, at - System.currentTimeMillis()) + 500) }
    override fun onInterrupt() {}
    override fun onDestroy() { handler.removeCallbacksAndMessages(null); current = null; super.onDestroy() }
}
