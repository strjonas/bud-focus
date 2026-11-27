package dev.bud.app

import java.time.Instant
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PolicyTest {
    private val now = Instant.parse("2026-10-02T12:00:00Z").toEpochMilli()

    private fun session(
        id: String = "one",
        start: String = "2026-10-02T12:00:00Z",
        end: String = "2026-10-02T13:00:00Z",
    ) =
        JSONObject()
            .put("id", id)
            .put("profileId", "social")
            .put("locked", true)
            .put("startsAt", start)
            .put("endsAt", end)
            .put("timeZone", "Europe/Berlin")
            .put("deviceIds", JSONArray(listOf("android")))
            .put("idempotencyKey", id)
            .put(
                "rules",
                JSONArray()
                    .put(
                        JSONObject()
                            .put("kind", "android_app")
                            .put("packageId", "com.zhiliaoapp.musically")
                    ),
            )

    private fun parsed(s: JSONObject) = Policy.parseSessions(JSONArray().put(s), "android")

    @Test
    fun newCooldownDoesNotForgetAnEarlierOpening() {
        val openedAt = 1_000L
        assertEquals(openedAt + 22 * 60_000L, Policy.quickCooldownUntil(openedAt, openedAt + 5 * 60_000L, 2, 20))
        assertEquals(openedAt + 12 * 60_000L, Policy.quickCooldownUntil(openedAt, openedAt + 12 * 60_000L, 1, 1))
    }

    @Test
    fun quickOpenRespectsEveryOverlappingCommitment() {
        val strict = JSONObject().put("kind", "android_app").put("packageId", "dev.bud.testtarget")
        val flexible = JSONObject(strict.toString()).put("quick", JSONObject().put("minutes", 2).put("cooldown", 10))
        val short = JSONObject(strict.toString()).put("quick", JSONObject().put("minutes", 1).put("cooldown", 20))
        assertNull(Policy.permittedQuick(listOf(strict, flexible)))
        assertNull(Policy.permittedQuick(listOf(flexible, strict)))
        val q = Policy.permittedQuick(listOf(flexible, short))!!
        assertEquals(1, q.getInt("minutes"))
        assertEquals(20, q.getInt("cooldown"))
    }

    @Test
    fun expiresAtExactDeadline() {
        val ss = parsed(session())
        assertEquals(1, Policy.activeRules(ss, now).size)
        assertTrue(Policy.activeRules(ss, now + Policy.HOUR).isEmpty())
    }

    @Test
    fun refusesForeignDevicesAndProtectedApps() {
        assertThrows(IllegalArgumentException::class.java) {
            Policy.parseSessions(JSONArray().put(session()), "foreign")
        }
        val s = session()
        s.getJSONArray("rules").getJSONObject(0).put("packageId", "com.android.settings")
        assertThrows(IllegalArgumentException::class.java) { parsed(s) }
    }

    @Test
    fun cannotDeleteOrExtendCommittedSession() {
        val old = parsed(session())
        assertEquals(1, Policy.merge(old, emptyList(), now).size)
        assertThrows(IllegalArgumentException::class.java) {
            Policy.merge(old, parsed(session(end = "2026-10-02T14:00:00Z")), now)
        }
    }

    @Test
    fun chainedAndOverlappingIntervalsUseRollingUnion() {
        val h = Policy.HOUR
        assertEquals(
            8 * h,
            Policy.maxWithinDay(listOf(22 * h to 26 * h, 26 * h to 30 * h, 23 * h to 24 * h)),
        )
        assertEquals(
            9 * h,
            Policy.maxWithinDay(listOf(0L to 4 * h, 4 * h to 8 * h, 8 * h to 9 * h)),
        )
        val sessions =
            listOf(
                session("a", end = "2026-10-02T16:00:00Z"),
                session("b", start = "2026-10-02T16:00:00Z", end = "2026-10-02T20:00:00Z"),
                session("c", start = "2026-10-02T20:00:00Z", end = "2026-10-02T21:00:00Z"),
            )
        assertThrows(IllegalArgumentException::class.java) {
            Policy.merge(emptyList(), Policy.parseSessions(JSONArray(sessions), "android"), now)
        }
    }

    @Test
    fun acceptsOffsetTimestampsButRejectsExcessiveHorizon() {
        val s =
            parsed(session(start = "2026-10-02T14:00:00+02:00", end = "2026-10-02T15:00:00+02:00"))
        assertEquals(now, s.single().start)
        assertThrows(IllegalArgumentException::class.java) {
            Policy.merge(
                emptyList(),
                parsed(session(start = "2026-10-05T12:00:00Z", end = "2026-10-05T13:00:00Z")),
                now,
            )
        }
    }

    @Test
    fun authorizedExceptionExpiresAndOldRevisionCannotRestoreIt() {
        val original = session().put("revision", 1)
        val old = parsed(original)
        val revised =
            JSONObject(original.toString())
                .put("revision", 2)
                .put(
                    "pauses",
                    JSONArray()
                        .put(
                            JSONObject()
                                .put("id", "pause")
                                .put("startsAt", "2026-10-02T12:00:00Z")
                                .put("endsAt", "2026-10-02T12:10:00Z")
                                .put("reason", "Urgent task")
                                .put("source", "assistant")
                        ),
                )
        val installed = Policy.merge(old, parsed(revised), now, true)
        assertTrue(Policy.activeRules(installed, now).isEmpty())
        assertEquals(1, Policy.activeRules(installed, now + 600_000).size)
        assertThrows(IllegalArgumentException::class.java) {
            Policy.merge(installed, old, now, true)
        }
        val ended = JSONObject(revised.toString()).put("revision", 3).put("status", "ended")
        assertTrue(
            Policy.activeRules(Policy.merge(installed, parsed(ended), now, true), now + 600_000)
                .isEmpty()
        )
    }

    @Test
    fun sevenDayCapIsLocalAndChainedSessionsCannotExtendIt() {
        val five = parsed(session(end = "2026-10-07T12:00:00Z"))
        assertEquals(1, Policy.merge(emptyList(), five, now, true).size)
        val extra =
            parsed(session("extra", start = "2026-10-07T12:00:00Z", end = "2026-10-10T12:00:00Z"))
        assertThrows(IllegalArgumentException::class.java) { Policy.merge(five, extra, now, true) }
    }

    @Test
    fun policyThreeAcceptsLongDistantBlocksThatPolicyTwoRefuses() {
        val long = parsed(session("long", "2026-11-20T12:00:00Z", "2026-11-30T12:00:00Z"))
        assertEquals(1, Policy.merge(emptyList(), long, now, authoritative = true, level = 3).size)
        assertThrows(IllegalArgumentException::class.java) {
            Policy.merge(emptyList(), long, now, authoritative = true, level = 2)
        }
    }
}
