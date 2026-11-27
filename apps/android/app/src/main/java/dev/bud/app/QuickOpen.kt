package dev.bud.app

import android.content.Context

/**
 * Quick open: a target whose rule has "quick" {minutes, cooldown} may be opened
 * briefly from the block screen, then stays blocked for the cooldown. Local to
 * this phone and never synced.
 */
object QuickOpen {
    private fun prefs(c: Context) = c.getSharedPreferences("bud-quick", Context.MODE_PRIVATE)

    fun openUntil(c: Context, key: String) = prefs(c).getLong("open:$key", 0)

    fun cooldownUntil(c: Context, key: String, minutes: Int = 0, cooldown: Int = 0) =
        Policy.quickCooldownUntil(prefs(c).getLong("at:$key", 0), prefs(c).getLong("cool:$key", 0), minutes, cooldown)

    fun isOpen(c: Context, rule: org.json.JSONObject, now: Long): Boolean {
        val quick = rule.optJSONObject("quick") ?: return false
        val key = Policy.key(rule)
        val openedAt = prefs(c).getLong("at:$key", 0)
        return openedAt > 0 && minOf(openUntil(c, key), openedAt + quick.optInt("minutes") * 60_000L) > now
    }

    fun open(c: Context, key: String, minutes: Int, cooldown: Int): Long {
        val until = System.currentTimeMillis() + minutes * 60_000L
        prefs(c).edit()
            .putLong("at:$key", System.currentTimeMillis())
            .putLong("open:$key", until)
            .putLong("cool:$key", until + cooldown * 60_000L)
            .commit()
        return until
    }
}
