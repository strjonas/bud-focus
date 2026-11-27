package dev.bud.app

import java.time.Duration
import java.time.Instant
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.OffsetDateTime
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeFormatterBuilder
import java.time.temporal.ChronoUnit
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

/**
 * The rules behind Bud's on-device assistant functions ([BudAppFunctions]), kept apart from
 * the Android service so JVM tests cover them. Invalid input throws IllegalArgumentException
 * and an unknown profile NoSuchElementException; messages are read by the calling assistant.
 */
object FocusTools {
    const val MIN_MINUTES = 5
    // The longest Start focusing choice in the app.
    const val MAX_MINUTES = 7 * 24 * 60
    // sessionRequestSchema.goal on the server.
    const val GOAL_MAX = 120
    const val REASON_MAX = 500
    // Kinds this phone enforces; Start focusing offers only profiles with one of them.
    val phoneKinds = setOf("android_app", "android_feature", "web_domain", "web_path")

    private val control = Regex("\\p{Cc}+")
    private val clockFormats =
        listOf("H:mm", "H.mm", "h:mma", "h.mma", "ha").map {
            DateTimeFormatterBuilder().parseCaseInsensitive().appendPattern(it).toFormatter(Locale.ENGLISH)
        }

    private fun clean(text: String?) = text?.replace(control, " ")?.replace(Regex("\\s+"), " ")?.trim().orEmpty()

    /** The end of a block that starts [now]: exactly one of [minutes] or [until] (a local time or date-time). */
    fun endTime(minutes: Int, until: String?, now: ZonedDateTime): ZonedDateTime {
        val text = clean(until)
        require(minutes == 0 || text.isEmpty()) { "Give either minutes or until, not both." }
        require(minutes != 0 || text.isNotEmpty()) {
            "Say how long: minutes ($MIN_MINUTES to $MAX_MINUTES) or until, a local time such as 18:30."
        }
        if (minutes != 0) {
            require(minutes in MIN_MINUTES..MAX_MINUTES) {
                "minutes must be between $MIN_MINUTES and $MAX_MINUTES (7 days)."
            }
            return now.plusMinutes(minutes.toLong())
        }
        val end = parseUntil(text, now)
        require(end.isAfter(now)) { "That end time has already passed." }
        val length = Duration.between(now, end)
        require(length >= Duration.ofMinutes(MIN_MINUTES.toLong())) {
            "That end time is less than $MIN_MINUTES minutes away."
        }
        require(length <= Duration.ofMinutes(MAX_MINUTES.toLong())) {
            "Blocks started from this phone last at most 7 days."
        }
        return end
    }

    /** "18:30", "6:30 pm", "6pm" mean the next such time; ISO date-times are taken as given. */
    fun parseUntil(text: String, now: ZonedDateTime): ZonedDateTime {
        runCatching { return OffsetDateTime.parse(text).atZoneSameInstant(now.zone) }
        runCatching { return LocalDateTime.parse(text).atZone(now.zone) }
        val compact = text.lowercase().replace("a.m.", "am").replace("p.m.", "pm").replace(" ", "")
        val time =
            clockFormats.firstNotNullOfOrNull { runCatching { LocalTime.parse(compact, it) }.getOrNull() }
        requireNotNull(time) { "Use a local time such as 18:30 or 6:30 pm for until." }
        val today = ZonedDateTime.of(now.toLocalDate(), time, now.zone)
        return if (today.isAfter(now)) today else ZonedDateTime.of(now.toLocalDate().plusDays(1), time, now.zone)
    }

    fun cleanGoal(goal: String?): String? {
        val text = clean(goal)
        if (text.isEmpty()) return null
        require(text.length <= GOAL_MAX) { "Keep the goal to $GOAL_MAX characters." }
        return text
    }

    /** Profiles this phone can start, as in the app's Start focusing picker. */
    fun profiles(snapshot: JSONObject): List<JSONObject> {
        val ps = snapshot.optJSONArray("profiles") ?: JSONArray()
        return (0 until ps.length()).map { ps.getJSONObject(it) }.filter { p ->
            val rs = p.optJSONArray("rules") ?: JSONArray()
            (0 until rs.length()).any { rs.getJSONObject(it).optString("kind") in phoneKinds }
        }
    }

    fun pickProfile(profiles: List<JSONObject>, name: String?): JSONObject {
        if (profiles.isEmpty())
            throw NoSuchElementException(
                "There is no profile with phone apps or websites yet. The user can create one in Bud's Profiles tab or ask their connected assistant."
            )
        val names = profiles.joinToString(", ") { it.getString("name") }
        val wanted = clean(name)
        if (wanted.isEmpty()) {
            require(profiles.size == 1) { "Several profiles exist; ask which one to block: $names." }
            return profiles[0]
        }
        val key = squash(wanted)
        profiles.singleOrNull { squash(it.getString("name")) == key }?.let { return it }
        val partial = profiles.filter { squash(it.getString("name")).contains(key) }
        require(partial.size <= 1) {
            "\"$wanted\" matches several profiles: ${partial.joinToString(", ") { it.getString("name") }}. Ask which one."
        }
        return partial.singleOrNull() ?: throw NoSuchElementException("No profile is named \"$wanted\". Profiles: $names.")
    }

    /** The same request the app's Start focusing sends: this phone only, starting now. */
    fun sessionRequest(
        profileId: String,
        start: ZonedDateTime,
        end: ZonedDateTime,
        deviceId: String,
        goal: String?,
        idempotencyKey: String,
    ): JSONObject =
        JSONObject()
            .put("profileId", profileId)
            .put("startsAt", start.toInstant().toString())
            .put("endsAt", end.toInstant().toString())
            .put("timeZone", start.zone.id)
            .put("deviceIds", JSONArray(listOf(deviceId)))
            .put("idempotencyKey", idempotencyKey)
            .apply { if (goal != null) put("goal", goal) }

    fun startedText(profile: String, goal: String?, end: ZonedDateTime, now: ZonedDateTime, installed: Boolean) =
        "Focus started: $profile is blocked on this phone until ${clock(end.toInstant().toEpochMilli(), now)}" +
            (goal?.let { " for \"$it\"" } ?: "") +
            if (installed) "." else ". Bud's server accepted it; this phone applies it at its next sync."

    /** What a rule is called on this phone, or null when another device enforces it. */
    fun ruleName(rule: JSONObject, appLabel: (String) -> String): String? =
        when (rule.optString("kind")) {
            "android_app" -> appLabel(rule.optString("packageId"))
            "android_feature" -> ShortVideo.label(rule.optString("feature"))
            "web_domain" -> rule.optString("domain")
            "web_path" -> rule.optString("domain") + rule.optString("pathPrefix")
            else -> null
        }

    fun statusText(
        sessions: List<Policy.Session>,
        profiles: List<JSONObject>,
        now: ZonedDateTime,
        enforcing: Boolean,
        name: (JSONObject) -> String?,
    ): String {
        val at = now.toInstant().toEpochMilli()
        val live = sessions.filter { it.raw.optString("status", "active") != "ended" && it.end > at }
        val active = live.filter { it.start <= at }
        val current = active.maxByOrNull { it.end }
        val rules = Policy.activeRules(active, at)
        val blocked = rules.mapNotNull(name).distinct()
        val next = live.filter { it.start > at }.minByOrNull { it.start }
        val parts = mutableListOf<String>()
        when {
            current == null -> parts += "Not focusing now."
            rules.isEmpty() ->
                parts +=
                    "Focus is paused until ${clock(resumeAt(active, at) ?: current.end, now)} and then resumes by itself; " +
                        "the block (${title(current)}) runs until ${clock(current.end, now)}."
            else -> {
                parts += "Protected until ${clock(current.end, now)}: ${title(current)}, ${remaining(current.end - at)} to go."
                if (active.size > 1) parts += "${active.size} blocks are running."
                parts += if (blocked.isEmpty()) "Nothing on this phone is in it." else "Blocked here: ${list(blocked)}."
                val open = active.flatMap { it.rules }.mapNotNull(name).distinct() - blocked.toSet()
                if (open.isNotEmpty()) parts += "Open briefly: ${list(open)}; focus resumes by itself."
            }
        }
        if (next != null) parts += "Next: ${title(next)}, ${span(next, now)}."
        else if (current == null) parts += "Nothing is planned on this phone."
        if (!enforcing && live.isNotEmpty())
            parts += "Warning: Bud's accessibility permission is off, so this phone does not enforce blocks until it is turned on in Bud."
        if (profiles.isNotEmpty()) parts += "Profiles to start: ${profiles.joinToString(", ") { it.getString("name") }}."
        return parts.joinToString(" ")
    }

    /**
     * Coaching context for a wish to open [target]. Nothing is opened here: a paired phone may
     * only use the shared two-minute emergency brake, which the user confirms in Bud.
     */
    fun opening(
        target: String,
        reason: String?,
        sessions: List<Policy.Session>,
        allowance: JSONObject?,
        now: ZonedDateTime,
        name: (JSONObject) -> String?,
        isQuickOpen: (JSONObject) -> Boolean = { false },
        quickCooldownUntil: (key: String, minutes: Int, cooldown: Int) -> Long = { _, _, _ -> 0L },
    ): OpeningContext {
        val wanted = clean(target)
        require(wanted.isNotEmpty() && wanted.length <= 200) { "Name the app or website, such as Instagram or youtube.com." }
        val why = clean(reason)
        require(why.length <= REASON_MAX) { "Keep the reason to $REASON_MAX characters." }
        val at = now.toInstant().toEpochMilli()
        val active = sessions.filter { it.raw.optString("status", "active") != "ended" && it.start <= at && at < it.end }
        val hits =
            active.flatMap { s ->
                Policy.activeRules(listOf(s), at).filter { matches(wanted, it, name) }.map { s to it }
            }
        // Overlapping commitments must all permit a quick open (FocusAccessibilityService).
        val quick =
            Policy.permittedQuick(hits.map { it.second })?.takeIf { hits.map { Policy.key(it.second) }.distinct().size == 1 }
        val holding = hits.filterNot { quick != null && isQuickOpen(JSONObject(it.second.toString()).put("quick", quick)) }
        val current = active.maxByOrNull { it.end }
        if (holding.isEmpty()) {
            val blocked = Policy.activeRules(active, at).mapNotNull(name).distinct()
            return OpeningContext(
                target = wanted,
                blockedNow = false,
                matches = emptyList(),
                goal = current?.let(::title),
                blockedUntil = null,
                minutesLeft = 0,
                quickOpenMinutes = 0,
                emergencyBrakeAvailable = false,
                guidance =
                    when {
                        hits.isNotEmpty() -> "$wanted is open briefly right now; no further opening is needed."
                        current == null -> "$wanted is not blocked: no block is running on this phone."
                        blocked.isEmpty() -> "$wanted is not blocked on this phone; nothing here is in the running block."
                        else ->
                            "Bud blocks nothing called $wanted on this phone right now, so no opening is needed. " +
                                "Blocked here: ${list(blocked)}. If $wanted is one of these under another name, ask again with that name."
                    },
            )
        }
        val until = holding.maxOf { it.first.end }
        val session = holding.first { it.first.end == until }.first
        val names = holding.mapNotNull { name(it.second) }.distinct()
        val key = Policy.key(holding.first().second)
        val cooling = quick?.let { quickCooldownUntil(key, it.getInt("minutes"), it.getInt("cooldown")) } ?: 0L
        val quickMinutes = if (quick != null && cooling <= at) quick.getInt("minutes") else 0
        val brake = allowance?.optBoolean("pauseAvailable", true) ?: true
        val brakeBack =
            allowance?.optString("pauseResetsAt")?.takeIf { it.isNotEmpty() && it != "null" }
                ?.let { runCatching { clock(Instant.parse(it).toEpochMilli(), now) }.getOrNull() }
        val left = remaining(until - at)
        val guidance = buildList {
            add("${list(names)} ${if (names.size == 1) "is" else "are"} blocked on this phone until ${clock(until, now)} for ${title(session)} ($left left).")
            add(
                if (why.isEmpty()) "No reason was given: ask in one short question what it is needed for."
                else "Decide from the reason whether this is an impulse or a real, specific need."
            )
            add("For an impulse, keep the block and mention the goal and the $left left.")
            add("For a real need, the options on this phone are:")
            when {
                quickMinutes > 0 ->
                    add("Bud's block screen lets the user open it for $quickMinutes min, then it stays blocked for ${quick!!.getInt("cooldown")} min;")
                quick != null -> add("its quick open is cooling down until ${clock(cooling, now)};")
            }
            add(
                if (brake) "the user's emergency brake in the Bud app pauses every block on all their devices for 2 minutes, once per 24 hours;"
                else "the emergency brake was used in the last 24 hours" + (brakeBack?.let { " and is available again from $it;" } ?: ";")
            )
            add(
                "a longer opening for only this app or site needs the user's connected assistant (ChatGPT or Claude with Bud), " +
                    "which can grant a short targeted exception. This function does not open anything."
            )
        }.joinToString(" ")
        return OpeningContext(
            target = wanted,
            blockedNow = true,
            matches = names,
            goal = title(session),
            blockedUntil = clock(until, now),
            minutesLeft = ((until - at + 59_999) / 60_000).toInt(),
            quickOpenMinutes = quickMinutes,
            emergencyBrakeAvailable = brake,
            guidance = guidance,
        )
    }

    private val filler = setOf("www", "com", "app", "the", "http", "https")

    private fun words(text: String) =
        text.lowercase().split(Regex("[^\\p{L}\\p{N}]+")).filter { it.isNotEmpty() && it !in filler }

    private fun squash(text: String) = text.lowercase().filter { it.isLetterOrDigit() }

    /** Whether the user's words name this rule: a site by address, otherwise by its words. */
    fun matches(target: String, rule: JSONObject, name: (JSONObject) -> String?): Boolean {
        val label = name(rule) ?: return false
        val text = target.trim().lowercase()
        val web = rule.optString("kind").startsWith("web_")
        if (web && '.' in text && text.none { it.isWhitespace() }) return WebRules.matching(text, listOf(rule)) != null
        if (text == rule.optString("packageId")) return true
        val asked = words(if ('.' in text && text.none { it.isWhitespace() }) text.substringBefore('/').substringBeforeLast('.') else text)
        val known = words(label)
        return asked.isNotEmpty() && asked.all { w -> known.any { it == w || (w.length >= 3 && it.startsWith(w)) } }
    }

    // The session's goal, in the user's words, when one was given (as on the Focus tab).
    fun title(s: Policy.Session) =
        s.raw.optString("goal").ifEmpty { s.raw.optString("profileName", s.raw.optString("profileId")) }.ifEmpty { "Focus" }

    private fun resumeAt(active: List<Policy.Session>, at: Long) =
        active.flatMap { s ->
            val ps = s.raw.optJSONArray("pauses") ?: JSONArray()
            (0 until ps.length()).map { ps.getJSONObject(it) }.filter {
                Instant.parse(it.getString("startsAt")).toEpochMilli() <= at && Instant.parse(it.getString("endsAt")).toEpochMilli() > at
            }.map { Instant.parse(it.getString("endsAt")).toEpochMilli() }
        }.minOrNull()

    private fun list(names: List<String>) =
        if (names.size <= 6) names.joinToString(", ") else names.take(5).joinToString(", ") + " and ${names.size - 5} more"

    /** "14:30" today, "tomorrow 09:00", otherwise "Mon 12 Oct 09:00", in the phone's time zone. */
    fun clock(at: Long, now: ZonedDateTime): String {
        val t = Instant.ofEpochMilli(at).atZone(now.zone)
        val hm = t.format(DateTimeFormatter.ofPattern("HH:mm"))
        return when (ChronoUnit.DAYS.between(now.toLocalDate(), t.toLocalDate())) {
            0L -> hm
            1L -> "tomorrow $hm"
            else -> t.format(DateTimeFormatter.ofPattern("EEE d MMM HH:mm", Locale.ENGLISH))
        }
    }

    private fun span(s: Policy.Session, now: ZonedDateTime): String {
        val sameDay =
            Instant.ofEpochMilli(s.start).atZone(now.zone).toLocalDate() == Instant.ofEpochMilli(s.end).atZone(now.zone).toLocalDate()
        val end = if (sameDay) Instant.ofEpochMilli(s.end).atZone(now.zone).format(DateTimeFormatter.ofPattern("HH:mm")) else clock(s.end, now)
        return "${clock(s.start, now)}–$end"
    }

    fun remaining(ms: Long): String {
        val minutes = maxOf(1, (ms + 59_999) / 60_000)
        return when {
            minutes < 60 -> "$minutes min"
            minutes < 48 * 60 -> "${minutes / 60} h" + (if (minutes % 60 > 0) " ${minutes % 60} min" else "")
            else -> "${minutes / 1440} d" + (if ((minutes / 60) % 24 > 0) " ${(minutes / 60) % 24} h" else "")
        }
    }
}
