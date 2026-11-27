package dev.bud.app

import android.accessibilityservice.AccessibilityServiceInfo
import android.view.accessibility.AccessibilityManager
import androidx.annotation.RequiresApi
import androidx.appfunctions.AppFunction
import androidx.appfunctions.AppFunctionAppUnknownException
import androidx.appfunctions.AppFunctionDeniedException
import androidx.appfunctions.AppFunctionElementNotFoundException
import androidx.appfunctions.AppFunctionException
import androidx.appfunctions.AppFunctionInvalidArgumentException
import androidx.appfunctions.AppFunctionSerializable
import androidx.appfunctions.AppFunctionService
import androidx.appfunctions.AppFunctionServiceEntryPoint
import java.time.ZonedDateTime
import java.time.temporal.ChronoUnit
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** What Bud knows about a wish to open a blocked app or website on this phone. */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class OpeningContext(
    /** The app or website as it was asked for. */
    val target: String,
    /** True when Bud blocks it on this phone right now. */
    val blockedNow: Boolean,
    /** Names of the blocked apps or websites that match the request; empty when none. */
    val matches: List<String>,
    /** The user's own goal for the block that holds it (or the running block), or the profile name. */
    val goal: String?,
    /** Local time when that block ends, such as "14:30" or "tomorrow 09:00"; null when not blocked. */
    val blockedUntil: String?,
    /** Whole minutes until that block ends; 0 when not blocked. */
    val minutesLeft: Int,
    /** Minutes the user may open it from Bud's block screen right now; 0 when not allowed or cooling down. */
    val quickOpenMinutes: Int,
    /** True when the user's shared two-minute emergency brake is available. */
    val emergencyBrakeAvailable: Boolean,
    /** The facts and the options in a few plain sentences. */
    val guidance: String,
)

/**
 * Bud's functions for on-device assistants (Android 16+ AppFunctions; APPFUNCTIONS.md). They use
 * only this phone's device credential, so they cannot end, shorten or open blocks. KSP generates
 * BudAppFunctionService; the manifest enables it only on API 36+.
 */
@RequiresApi(36)
@AppFunctionServiceEntryPoint(serviceName = "BudAppFunctionService", appFunctionXmlFileName = "bud_app_functions")
abstract class BudAppFunctions : AppFunctionService() {
    /**
     * Start a focus block on this phone now: Bud blocks the apps and websites of one of the user's
     * profiles until the end time. The block is a commitment that ends by itself; these functions
     * cannot end or shorten it.
     *
     * @param minutes Length in minutes, from 5 to 10080 (7 days). Use 0 when until is given.
     * @param until Local end time instead of minutes, such as "18:30", "6:30 pm" or "2026-10-10T09:00".
     *   A time of day means its next occurrence. Leave empty when minutes is given.
     * @param goal What the user wants to get done, in their own words, at most 120 characters.
     *   Bud shows it on the block screen and quotes it when they ask to open something.
     * @param profile Name of the profile to block, such as "Social". Needed when the user has several
     *   profiles; focusStatus lists them.
     * @return One line confirming the profile and the end time.
     */
    @AppFunction(isDescribedByKDoc = true)
    suspend fun startFocus(minutes: Int = 0, until: String? = null, goal: String? = null, profile: String? = null): String =
        answer {
            val now = ZonedDateTime.now().truncatedTo(ChronoUnit.SECONDS)
            val end = FocusTools.endTime(minutes, until, now)
            val text = FocusTools.cleanGoal(goal)
            val store = Store(this)
            val deviceId = store.deviceId()
            if (deviceId == null || store.token() == null)
                throw AppFunctionDeniedException("Bud is not paired on this phone yet. The user opens Bud and pairs it first.")
            val chosen = FocusTools.pickProfile(FocusTools.profiles(store.snapshot()), profile)
            val request =
                FocusTools.sessionRequest(chosen.getString("id"), now, end, deviceId, text, UUID.randomUUID().toString())
            try {
                Sync.post(this, "/device/sessions", request)
            } catch (e: Exception) {
                throw AppFunctionAppUnknownException(
                    "Bud could not confirm the block: ${e.message ?: "no connection"}. Check focusStatus before trying again."
                )
            }
            val installed = runCatching { Sync.fetch(this) }.isSuccess
            FocusTools.startedText(chosen.getString("name"), text, end, now, installed)
        }

    /**
     * Get what Bud protects on this phone right now: until when, the user's goal, what is blocked,
     * what comes next and the profiles that can be started. Reads this phone's cached schedule; no
     * network is needed.
     *
     * @return A few plain sentences.
     */
    @AppFunction(isDescribedByKDoc = true)
    suspend fun focusStatus(): String = answer {
        val store = Store(this)
        if (store.deviceId() == null) return@answer "Bud is not paired on this phone, so nothing is blocked here."
        FocusTools.statusText(
            runCatching { store.sessions() }.getOrDefault(emptyList()),
            FocusTools.profiles(store.snapshot()),
            ZonedDateTime.now(),
            enforcing(),
            ::name,
        )
    }

    /**
     * Check a wish to open or unblock an app or website during focus, before anything changes.
     * Returns the user's goal, the time left, whether the target is blocked and the honest options.
     * It opens nothing: a quick open or the two-minute emergency brake is used by the user in Bud,
     * and a longer opening for one target needs the user's connected assistant (ChatGPT or Claude with Bud).
     *
     * @param target The app or website, such as "Instagram" or "youtube.com".
     * @param reason Why the user wants it, in their words; empty when they gave no reason. Not stored or sent.
     * @return The coaching context for this request.
     */
    @AppFunction(isDescribedByKDoc = true)
    suspend fun requestOpening(target: String, reason: String? = null): OpeningContext = answer {
        val store = Store(this)
        val now = ZonedDateTime.now()
        if (store.deviceId() == null)
            return@answer FocusTools.opening(target, reason, emptyList(), null, now, ::name)
        FocusTools.opening(
            target,
            reason,
            runCatching { store.sessions() }.getOrDefault(emptyList()),
            store.snapshot().optJSONObject("allowance"),
            now,
            ::name,
            isQuickOpen = { QuickOpen.isOpen(this, it, System.currentTimeMillis()) },
            quickCooldownUntil = { key, m, c -> QuickOpen.cooldownUntil(this, key, m, c) },
        )
    }

    private val labels = mutableMapOf<String, String>()

    // App labels are untrusted text; they are cleaned and shortened like the catalog.
    private fun name(rule: JSONObject) =
        FocusTools.ruleName(rule) { pkg ->
            synchronized(labels) {
                labels.getOrPut(pkg) {
                    runCatching {
                        packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString()
                            .replace(Regex("[\\x00-\\x1f\\x7f]"), " ").trim().take(80)
                    }.getOrNull()?.ifEmpty { null } ?: pkg
                }
            }
        }

    private fun enforcing() =
        getSystemService(AccessibilityManager::class.java)
            .getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)
            .any { it.resolveInfo.serviceInfo.packageName == packageName }

    /** Runs off the main thread and turns validation failures into AppFunction errors for the caller. */
    private suspend fun <T> answer(block: () -> T): T =
        withContext(Dispatchers.IO) {
            try {
                block()
            } catch (e: AppFunctionException) {
                throw e
            } catch (e: NoSuchElementException) {
                throw AppFunctionElementNotFoundException(e.message ?: "Not found.")
            } catch (e: IllegalArgumentException) {
                throw AppFunctionInvalidArgumentException(e.message ?: "Invalid input.")
            }
        }
}
