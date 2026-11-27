package dev.bud.app

import java.time.Instant
import java.time.ZoneId
import org.json.JSONArray
import org.json.JSONObject

/** Local hard ceilings cannot be changed by a server or assistant. */
object Policy {
    const val HOUR = 3_600_000L
    const val DAY = 24 * HOUR
    val protectedPackages =
        setOf(
            "dev.bud.app",
            "com.android.settings",
            "com.android.systemui",
            "com.android.phone",
            "com.google.android.dialer",
            "com.google.android.apps.nexuslauncher",
            "com.android.launcher3",
            "com.openai.chatgpt",
            "com.anthropic.claude",
            "com.android.chrome",
        )

    data class Session(
        val id: String,
        val start: Long,
        val end: Long,
        val rules: List<JSONObject>,
        val raw: JSONObject,
    )

    fun parseSessions(items: JSONArray, deviceId: String): List<Session> =
        (0 until items.length()).map { i ->
            val s = items.getJSONObject(i)
            require(s.getBoolean("locked")) { "Only locked snapshots are accepted" }
            require(
                s.getJSONArray("deviceIds").let { ds ->
                    (0 until ds.length()).any { ds.getString(it) == deviceId }
                }
            )
            ZoneId.of(s.getString("timeZone"))
            val start = Instant.parse(s.getString("startsAt")).toEpochMilli()
            val end = Instant.parse(s.getString("endsAt")).toEpochMilli()
            // Per-version limits are checked in merge; this is the absolute bound.
            require(end > start && end - start <= 366 * DAY) { "Duration exceeds the local limit" }
            require(s.optString("status", "active") in listOf("active", "ended"))
            require(s.optInt("revision", 0) >= 0)
            val rs = s.getJSONArray("rules")
            require(rs.length() in 1..50)
            val rules =
                (0 until rs.length()).map { n ->
                    rs.getJSONObject(n).also { r ->
                        when (r.getString("kind")) {
                            "android_app" -> require(r.getString("packageId") !in protectedPackages)
                            "android_feature" ->
                                require(
                                    ShortVideo.packages[r.getString("feature")] == r.getString("packageId")
                                )
                            "web_domain",
                            "web_path",
                            "mac_app" -> Unit // Other adapters declare these capabilities.
                            else -> error("Unknown rule type")
                        }
                    }
                }
            val pauses = s.optJSONArray("pauses") ?: JSONArray()
            require(pauses.length() <= 64)
            for (n in 0 until pauses.length()) {
                val pause = pauses.getJSONObject(n)
                val a = Instant.parse(pause.getString("startsAt")).toEpochMilli()
                val b = Instant.parse(pause.getString("endsAt")).toEpochMilli()
                require(a >= start && b <= end && b > a && b - a <= HOUR)
                pause.optJSONArray("rules")?.let { selected ->
                    require(
                        (0 until selected.length()).all { i ->
                            rules.any { key(it) == key(selected.getJSONObject(i)) }
                        }
                    )
                }
            }
            Session(s.getString("id"), start, end, rules, s)
        }

    fun merge(
        old: List<Session>,
        received: List<Session>,
        now: Long,
        authoritative: Boolean = false,
        // Server policy level: 3 has no product limits, only a one-year sanity bound.
        level: Int = if (authoritative) 2 else 1,
    ): List<Session> {
        val open = level >= 3
        if (!authoritative)
            require(received.all { it.end - it.start <= 4 * HOUR }) {
                "Duration exceeds the legacy local limit"
            }
        val kept = old.filter { it.end > now - 7 * DAY }.associateBy { it.id }.toMutableMap()
        for (s in received) {
            val previous = kept[s.id]
            // Changes require a newer authenticated policy revision; omission never implies
            // cancellation.
            if (previous != null) {
                val unchanged =
                    previous.start == s.start &&
                        previous.end == s.end &&
                        previous.rules.map { key(it) } == s.rules.map { key(it) } &&
                        previous.raw.optString("status", "active") ==
                            s.raw.optString("status", "active") &&
                        (previous.raw.optJSONArray("pauses") ?: JSONArray()).toString() ==
                            (s.raw.optJSONArray("pauses") ?: JSONArray()).toString()
                require(s.raw.optInt("revision", 0) >= previous.raw.optInt("revision", 0)) {
                    "Old session revision refused"
                }
                require(
                    unchanged ||
                        (authoritative &&
                            s.raw.optInt("revision", 0) > previous.raw.optInt("revision", 0))
                ) {
                    "A locked session was changed without an authorized revision"
                }
                kept[s.id] = s
            } else {
                require(
                    s.start <= now + (if (open) 366 * DAY else if (authoritative) 30 * DAY else 48 * HOUR)
                ) {
                    "Start exceeds local horizon"
                }
                kept[s.id] = s
            }
        }
        val result = kept.values.sortedBy { it.start }
        val live = result.filter { it.raw.optString("status", "active") != "ended" }
        if (!open)
            require(received.all { it.end - it.start <= 7 * DAY }) { "Duration exceeds the local limit" }
        require(live.count { it.end > now } <= if (open) 1000 else if (authoritative) 64 else 16) {
            "Too many pending sessions"
        }
        if (open) Unit
        else if (authoritative)
            require(maxContinuous(live.map { it.start to it.end }) <= 7 * DAY) {
                "Continuous block exceeds seven days"
            }
        else
            require(maxWithinDay(live.map { it.start to it.end }) <= 8 * HOUR) {
                "Rolling daily limit exceeded"
            }
        return result
    }

    fun maxWithinDay(intervals: List<Pair<Long, Long>>): Long {
        val merged = mutableListOf<Pair<Long, Long>>()
        for ((a, b) in intervals.sortedBy { it.first }) {
            val last = merged.lastOrNull()
            if (last != null && a <= last.second)
                merged[merged.lastIndex] = last.first to maxOf(last.second, b)
            else merged.add(a to b)
        }
        return merged
            .flatMap { listOf(it.first, it.second, it.first - DAY, it.second - DAY) }
            .maxOfOrNull { w ->
                merged.sumOf { (a, b) -> maxOf(0L, minOf(b, w + DAY) - maxOf(a, w)) }
            } ?: 0L
    }

    fun key(r: JSONObject) =
        listOf(
                "kind",
                "packageId",
                "feature",
                "bundleId",
                "domain",
                "pathPrefix",
                "includeSubdomains",
            )
            .joinToString("|") { r.optString(it, "") }

    fun permittedQuick(rules: List<JSONObject>): JSONObject? {
        val quick = rules.map { it.optJSONObject("quick") ?: return null }
        if (quick.isEmpty()) return null
        return JSONObject().put("minutes", quick.minOf { it.getInt("minutes") })
            .put("cooldown", quick.maxOf { it.getInt("cooldown") })
    }

    fun quickCooldownUntil(openedAt: Long, storedUntil: Long, minutes: Int, cooldown: Int): Long =
        maxOf(storedUntil, if (openedAt > 0) openedAt + (minutes + cooldown) * 60_000L else 0)

    fun boundaries(s: Session): List<Long> {
        val ps = s.raw.optJSONArray("pauses") ?: JSONArray()
        return listOf(s.start, s.end) +
            (0 until ps.length()).flatMap {
                val p = ps.getJSONObject(it)
                listOf(
                    Instant.parse(p.getString("startsAt")).toEpochMilli(),
                    Instant.parse(p.getString("endsAt")).toEpochMilli(),
                )
            }
    }

    fun maxContinuous(intervals: List<Pair<Long, Long>>): Long {
        var end = Long.MIN_VALUE
        var start = 0L
        var result = 0L
        for ((a, b) in intervals.sortedBy { it.first }) {
            if (a > end) {
                start = a
                end = b
            } else end = maxOf(end, b)
            result = maxOf(result, end - start)
        }
        return result
    }

    fun activeRules(sessions: List<Session>, now: Long) =
        sessions
            .filter {
                it.raw.optString("status", "active") != "ended" && it.start <= now && now < it.end
            }
            .flatMap { s ->
                val ps = s.raw.optJSONArray("pauses") ?: JSONArray()
                val active =
                    (0 until ps.length())
                        .map { ps.getJSONObject(it) }
                        .filter {
                            Instant.parse(it.getString("startsAt")).toEpochMilli() <= now &&
                                now < Instant.parse(it.getString("endsAt")).toEpochMilli()
                        }
                if (active.any { !it.has("rules") }) emptyList()
                else
                    s.rules.filter { r ->
                        active.none { p ->
                            p.getJSONArray("rules").let { rs ->
                                (0 until rs.length()).any { key(rs.getJSONObject(it)) == key(r) }
                            }
                        }
                    }
            }
}
