package dev.bud.app

import java.time.Duration
import java.time.ZoneId
import java.time.ZonedDateTime
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class FocusToolsTest {
    private val berlin = ZoneId.of("Europe/Berlin")
    private val now = ZonedDateTime.of(2026, 10, 9, 12, 0, 0, 0, berlin)
    private val apps = mapOf("com.instagram.android" to "Instagram", "com.twitter.android" to "X")
    private val name = { r: JSONObject -> FocusTools.ruleName(r) { apps[it] ?: it } }

    private fun app(pkg: String) = JSONObject().put("kind", "android_app").put("packageId", pkg)

    private fun site(domain: String, path: String? = null) =
        JSONObject().put("kind", if (path == null) "web_domain" else "web_path").put("domain", domain)
            .apply { if (path != null) put("pathPrefix", path) }

    private fun session(
        start: String = "2026-10-09T09:00:00Z",
        end: String = "2026-10-09T11:30:00Z",
        rules: List<JSONObject> = listOf(app("com.instagram.android"), site("youtube.com")),
        goal: String? = "finish the essay",
        pauses: JSONArray = JSONArray(),
        status: String = "active",
    ) =
        JSONObject()
            .put("id", start + end)
            .put("profileId", "social")
            .put("profileName", "Social")
            .put("locked", true)
            .put("status", status)
            .put("startsAt", start)
            .put("endsAt", end)
            .put("timeZone", "Europe/Berlin")
            .put("deviceIds", JSONArray(listOf("android")))
            .put("rules", JSONArray(rules))
            .put("pauses", pauses)
            .apply { if (goal != null) put("goal", goal) }

    private fun parsed(vararg s: JSONObject) = Policy.parseSessions(JSONArray(s.toList()), "android")

    private fun pause(start: String, end: String, rules: List<JSONObject>? = null) =
        JSONObject().put("startsAt", start).put("endsAt", end).put("reason", "test")
            .apply { if (rules != null) put("rules", JSONArray(rules)) }

    private fun profile(id: String, name: String, vararg rules: JSONObject) =
        JSONObject().put("id", id).put("name", name).put("rules", JSONArray(rules.toList()))

    private fun invalid(block: () -> Unit): String =
        assertThrows(IllegalArgumentException::class.java) { block() }.message!!

    @Test
    fun minutesMustBeWithinQuickFocusBounds() {
        assertEquals(now.plusMinutes(25), FocusTools.endTime(25, null, now))
        assertEquals(now.plusDays(7), FocusTools.endTime(10080, "  ", now))
        assertTrue(invalid { FocusTools.endTime(4, null, now) }.contains("between 5 and 10080"))
        invalid { FocusTools.endTime(10081, null, now) }
        invalid { FocusTools.endTime(-30, null, now) }
        assertTrue(invalid { FocusTools.endTime(30, "18:00", now) }.contains("not both"))
        assertTrue(invalid { FocusTools.endTime(0, null, now) }.contains("Say how long"))
    }

    @Test
    fun untilAcceptsLocalTimesAndDateTimes() {
        val today = { h: Int, m: Int -> ZonedDateTime.of(2026, 10, 9, h, m, 0, 0, berlin) }
        assertEquals(today(18, 30), FocusTools.endTime(0, "18:30", now))
        assertEquals(today(18, 30), FocusTools.endTime(0, "6:30 pm", now))
        assertEquals(today(18, 30), FocusTools.endTime(0, "6:30 P.M.", now))
        assertEquals(today(18, 0), FocusTools.endTime(0, "6pm", now))
        assertEquals(today(18, 30), FocusTools.endTime(0, "18.30", now))
        // A time that has passed today means tomorrow.
        assertEquals(today(11, 0).plusDays(1), FocusTools.endTime(0, "11:00", now))
        assertEquals(today(9, 0).plusDays(1), FocusTools.endTime(0, "2026-10-10T09:00", now))
        assertEquals(today(18, 0), FocusTools.endTime(0, "2026-10-09T16:00:00Z", now).withZoneSameInstant(berlin))
        assertTrue(invalid { FocusTools.endTime(0, "2026-10-09T11:00", now) }.contains("already passed"))
        assertTrue(invalid { FocusTools.endTime(0, "12:03", now) }.contains("less than 5 minutes"))
        assertTrue(invalid { FocusTools.endTime(0, "2026-10-17T12:01", now) }.contains("at most 7 days"))
        assertTrue(invalid { FocusTools.endTime(0, "after lunch", now) }.contains("18:30"))
        invalid { FocusTools.endTime(0, "25:00", now) }
    }

    @Test
    fun untilKeepsWallClockAcrossDaylightSavingEnd() {
        // Berlin falls back on 2026-10-25 at 03:00: 23:00 to 09:00 is eleven hours.
        val evening = ZonedDateTime.of(2026, 10, 24, 23, 0, 0, 0, berlin)
        val end = FocusTools.endTime(0, "09:00", evening)
        assertEquals("2026-10-25T08:00:00Z", end.toInstant().toString())
        assertEquals(Duration.ofHours(11), Duration.between(evening, end))
    }

    @Test
    fun goalIsCleanedAndBounded() {
        assertNull(FocusTools.cleanGoal(null))
        assertNull(FocusTools.cleanGoal(" \n\t "))
        assertEquals("finish the essay", FocusTools.cleanGoal("  finish\u0000 the \n essay "))
        assertEquals(120, FocusTools.cleanGoal("x".repeat(120))!!.length)
        assertTrue(invalid { FocusTools.cleanGoal("x".repeat(121)) }.contains("120"))
    }

    @Test
    fun profilesAreThoseThisPhoneCanBlock() {
        val snapshot =
            JSONObject().put(
                "profiles",
                JSONArray()
                    .put(profile("social", "Social", app("com.instagram.android")))
                    .put(profile("mac", "Mac only", JSONObject().put("kind", "mac_app").put("bundleId", "com.apple.Music")))
                    .put(profile("deep", "Deep work", site("news.ycombinator.com")))
                    .put(profile("reels", "Reels", JSONObject().put("kind", "android_feature").put("packageId", "com.instagram.android").put("feature", "instagram_reels"))),
            )
        val ps = FocusTools.profiles(snapshot)
        assertEquals(listOf("Social", "Deep work", "Reels"), ps.map { it.getString("name") })
        assertEquals("social", FocusTools.pickProfile(ps, "SOCIAL ").getString("id"))
        assertEquals("deep", FocusTools.pickProfile(ps, "work").getString("id"))
        assertTrue(invalid { FocusTools.pickProfile(ps, null) }.contains("Social, Deep work, Reels"))
        assertTrue(assertThrows(NoSuchElementException::class.java) { FocusTools.pickProfile(ps, "Games") }.message!!.contains("Profiles: Social"))
        assertTrue(invalid { FocusTools.pickProfile(ps, "e") }.contains("several profiles"))
        assertEquals("social", FocusTools.pickProfile(ps.take(1), null).getString("id"))
        assertThrows(NoSuchElementException::class.java) { FocusTools.pickProfile(emptyList(), "Social") }
    }

    @Test
    fun requestMatchesTheAppsQuickFocusBody() {
        val end = now.plusMinutes(50)
        val r = FocusTools.sessionRequest("social", now, end, "android", "finish the essay", "key-1")
        assertEquals(setOf("profileId", "startsAt", "endsAt", "timeZone", "deviceIds", "idempotencyKey", "goal"), r.keys().asSequence().toSet())
        assertEquals("2026-10-09T10:00:00Z", r.getString("startsAt"))
        assertEquals("2026-10-09T10:50:00Z", r.getString("endsAt"))
        assertEquals("Europe/Berlin", r.getString("timeZone"))
        assertEquals("[\"android\"]", r.getJSONArray("deviceIds").toString())
        assertFalse(FocusTools.sessionRequest("social", now, end, "android", null, "key-2").has("goal"))
    }

    @Test
    fun confirmationSaysWhetherThePhoneInstalledIt() {
        val end = now.plusMinutes(90)
        assertEquals(
            "Focus started: Social is blocked on this phone until 13:30 for \"finish the essay\".",
            FocusTools.startedText("Social", "finish the essay", end, now, true),
        )
        assertEquals(
            "Focus started: Social is blocked on this phone until tomorrow 09:00. Bud's server accepted it; this phone applies it at its next sync.",
            FocusTools.startedText("Social", null, ZonedDateTime.of(2026, 10, 10, 9, 0, 0, 0, berlin), now, false),
        )
    }

    @Test
    fun statusWhenNothingIsPlanned() {
        assertEquals(
            "Not focusing now. Nothing is planned on this phone. Profiles to start: Social.",
            FocusTools.statusText(emptyList(), listOf(profile("social", "Social", app("x"))), now, true, name),
        )
    }

    @Test
    fun statusNamesTheGoalTargetsAndNextBlock() {
        val mac = JSONObject().put("kind", "mac_app").put("bundleId", "com.apple.Music")
        val sessions =
            parsed(
                session(rules = listOf(app("com.instagram.android"), site("youtube.com"), mac)),
                session(start = "2026-10-10T07:00:00Z", end = "2026-10-10T09:00:00Z", goal = null),
                session(start = "2026-10-09T08:00:00Z", end = "2026-10-09T12:00:00Z", status = "ended"),
            )
        assertEquals(
            "Protected until 13:30: finish the essay, 1 h 30 min to go. Blocked here: Instagram, youtube.com. " +
                "Next: Social, tomorrow 09:00–11:00.",
            FocusTools.statusText(sessions, emptyList(), now, true, name),
        )
        assertTrue(
            FocusTools.statusText(sessions, emptyList(), now, false, name)
                .endsWith("Warning: Bud's accessibility permission is off, so this phone does not enforce blocks until it is turned on in Bud.")
        )
    }

    @Test
    fun statusShowsBriefOpeningsAndTheEmergencyBrake() {
        val targeted =
            JSONArray().put(pause("2026-10-09T09:55:00Z", "2026-10-09T10:05:00Z", listOf(site("youtube.com"))))
        assertEquals(
            "Protected until 13:30: finish the essay, 1 h 30 min to go. Blocked here: Instagram. " +
                "Open briefly: youtube.com; focus resumes by itself.",
            FocusTools.statusText(parsed(session(pauses = targeted)), emptyList(), now, true, name),
        )
        val brake = JSONArray().put(pause("2026-10-09T09:59:00Z", "2026-10-09T10:01:00Z"))
        assertEquals(
            "Focus is paused until 12:01 and then resumes by itself; the block (finish the essay) runs until 13:30.",
            FocusTools.statusText(parsed(session(pauses = brake)), emptyList(), now, true, name),
        )
    }

    @Test
    fun openingCoachesBeforeAnythingChanges() {
        val allowance = JSONObject().put("pauseAvailable", true)
        val o = FocusTools.opening("instagram", "", parsed(session()), allowance, now, name)
        assertTrue(o.blockedNow)
        assertEquals(listOf("Instagram"), o.matches)
        assertEquals("finish the essay", o.goal)
        assertEquals("13:30", o.blockedUntil)
        assertEquals(90, o.minutesLeft)
        assertEquals(0, o.quickOpenMinutes)
        assertTrue(o.emergencyBrakeAvailable)
        assertTrue(o.guidance.startsWith("Instagram is blocked on this phone until 13:30 for finish the essay (1 h 30 min left)."))
        assertTrue(o.guidance.contains("ask in one short question"))
        assertTrue(o.guidance.contains("emergency brake in the Bud app pauses every block on all their devices for 2 minutes"))
        assertTrue(o.guidance.contains("connected assistant (ChatGPT or Claude with Bud)"))
        assertTrue(o.guidance.endsWith("This function does not open anything."))

        val used = JSONObject().put("pauseAvailable", false).put("pauseResetsAt", "2026-10-10T06:30:00Z")
        val again = FocusTools.opening("Instagram", "my friend sent a DM about tonight", parsed(session()), used, now, name)
        assertFalse(again.emergencyBrakeAvailable)
        assertTrue(again.guidance.contains("Decide from the reason"))
        assertTrue(again.guidance.contains("available again from tomorrow 08:30"))
    }

    @Test
    fun openingMatchesSitesByAddressAndAppsByName() {
        val rules =
            listOf(app("com.instagram.android"), app("com.twitter.android"), site("youtube.com"), site("reddit.com", "/r/all"))
        val ss = parsed(session(rules = rules))
        val hit = { t: String -> FocusTools.opening(t, null, ss, null, now, name).matches }
        assertEquals(listOf("youtube.com"), hit("https://www.youtube.com/watch?v=1"))
        assertEquals(listOf("youtube.com"), hit("YouTube"))
        assertEquals(listOf("X"), hit("x.com"))
        assertEquals(listOf("Instagram"), hit("insta"))
        assertEquals(listOf("Instagram"), hit("com.instagram.android"))
        assertEquals(emptyList<String>(), hit("gram"))
        assertEquals(listOf("reddit.com/r/all"), hit("reddit.com/r/all"))
        assertEquals(emptyList<String>(), hit("reddit.com/r/androiddev"))
        val other = FocusTools.opening("Duolingo", null, ss, null, now, name)
        assertFalse(other.blockedNow)
        assertTrue(other.guidance.contains("Bud blocks nothing called Duolingo on this phone right now"))
        assertTrue(other.guidance.contains("Blocked here: Instagram, X, youtube.com, reddit.com/r/all."))
    }

    @Test
    fun openingReportsQuickOpenAndItsCooldown() {
        val quick = app("com.instagram.android").put("quick", JSONObject().put("minutes", 2).put("cooldown", 10))
        val ss = parsed(session(rules = listOf(quick)))
        val free = FocusTools.opening("Instagram", null, ss, null, now, name)
        assertEquals(2, free.quickOpenMinutes)
        assertTrue(free.guidance.contains("open it for 2 min, then it stays blocked for 10 min"))
        val at = now.toInstant().toEpochMilli()
        val cooling = FocusTools.opening("Instagram", null, ss, null, now, name, quickCooldownUntil = { _, _, _ -> at + 5 * 60_000 })
        assertEquals(0, cooling.quickOpenMinutes)
        assertTrue(cooling.guidance.contains("cooling down until 12:05"))
        val open = FocusTools.opening("Instagram", null, ss, null, now, name, isQuickOpen = { true })
        assertFalse(open.blockedNow)
        assertTrue(open.guidance.contains("open briefly right now"))
    }

    @Test
    fun openingWithoutABlockOrInput() {
        val idle = FocusTools.opening("Instagram", null, emptyList(), null, now, name)
        assertFalse(idle.blockedNow)
        assertFalse(idle.emergencyBrakeAvailable)
        assertEquals("Instagram is not blocked: no block is running on this phone.", idle.guidance)
        invalid { FocusTools.opening("  ", null, emptyList(), null, now, name) }
        assertTrue(invalid { FocusTools.opening("Instagram", "x".repeat(501), emptyList(), null, now, name) }.contains("500"))
    }
}
