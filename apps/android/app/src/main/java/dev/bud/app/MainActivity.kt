package dev.bud.app

import android.Manifest
import android.accessibilityservice.AccessibilityServiceInfo
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.accessibility.AccessibilityManager
import android.widget.*
import com.google.firebase.messaging.FirebaseMessaging
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

class MainActivity : Activity() {
    private lateinit var content: LinearLayout
    private lateinit var tabs: LinearLayout
    private var tab = "Focus"
    private val expandedProfiles = mutableSetOf<String>()
    private var busy = false
    private var lastFocusSignature = ""
    // A scanned dashboard pairing link (server, code), awaiting confirmation.
    private var invite: Pair<String, String>? = null

    private class Step(
        val title: String,
        val done: Boolean,
        val detail: String,
        val action: Pair<String, () -> Unit>? = null,
        val optional: Boolean = false,
    )

    private fun configuredBlocking() =
        getSystemService(AccessibilityManager::class.java)
            .getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)
            .any { it.resolveInfo.serviceInfo.packageName == packageName }

    private fun focusSignature(): String {
        val store = Store(this)
        val now = System.currentTimeMillis()
        return store.snapshot().optLong("version").toString() +
            store.status() +
            (FocusAccessibilityService.current != null) +
            Sync.canExact(this) +
            store.sessions().joinToString { s ->
                s.id + (s.start <= now) + (s.end <= now) + Policy.activeRules(listOf(s), now).size
            }
    }

    private val handler = Handler(Looper.getMainLooper())
    private var catalog: List<AppCatalog.App> = emptyList()
    private val tick =
        object : Runnable {
            override fun run() {
                if (tab == "Focus" && !busy && focusSignature() != lastFocusSignature) render()
                handler.postDelayed(this, 15_000)
            }
        }
    // Same identity as the web dashboard: paper and ink, serif headings,
    // monospaced times, hairline rules instead of boxes (colors.xml).
    private fun color(id: Int) = getColor(id)

    private val ink
        get() = color(R.color.ink)

    private fun dp(n: Int) = (n * resources.displayMetrics.density).toInt()

    private fun column() = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }

    private fun row() =
        LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

    private fun text(value: String, size: Float = 16f, tint: Int = R.color.ink) =
        TextView(this).apply {
            text = value
            textSize = size
            setTextColor(color(tint))
            setLineSpacing(0f, 1.15f)
            setPadding(0, dp(4), 0, dp(4))
            Look.words(this)
        }

    private fun muted(value: String, size: Float = 14f) = text(value, size, R.color.muted)

    private fun heading(value: String, size: Float = 26f) =
        text(value, size).apply {
            Look.words(this, 0.65f, 640)
            letterSpacing = -0.02f
        }

    private fun mono(value: String, size: Float = 15f) = text(value, size).apply { Look.mono(this) }

    private fun rect(fill: Int, line: Int = fill) =
        GradientDrawable().apply {
            setColor(fill)
            setStroke(dp(1), line)
            cornerRadius = dp(8).toFloat()
        }

    private fun button(value: String, action: () -> Unit) =
        Button(this).apply {
            text = value
            isAllCaps = false
            isEnabled = !busy
            alpha = if (busy) 0.45f else 1f
            textSize = 15f
            Look.words(this, 0.3f, 620)
            setTextColor(color(R.color.on_ink))
            background = rect(ink)
            stateListAnimator = null
            minHeight = 0
            minimumHeight = 0
            setPadding(dp(18), dp(11), dp(18), dp(11))
            setOnClickListener { action() }
            layoutParams =
                LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                    )
                    .apply { setMargins(0, dp(10), dp(10), dp(4)) }
        }

    private fun secondary(value: String, action: () -> Unit) =
        button(value, action).apply {
            setTextColor(ink)
            background = rect(color(R.color.paper), ink)
        }

    // Quiet actions read as underlined text, not buttons.
    private fun link(value: String, action: () -> Unit) =
        text(value, 15f).apply {
            paintFlags = paintFlags or Paint.UNDERLINE_TEXT_FLAG
            setPadding(0, dp(10), dp(18), dp(10))
            isEnabled = !busy
            setOnClickListener { action() }
        }

    private fun rule(thick: Int = 1, tint: Int = R.color.rule) =
        View(this).apply {
            setBackgroundColor(color(tint))
            layoutParams =
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(thick))
        }

    private fun field(hintText: String) =
        EditText(this).apply {
            hint = hintText
            textSize = 17f
            setTextColor(ink)
            setHintTextColor(color(R.color.faint))
            backgroundTintList = ColorStateList.valueOf(color(R.color.rule))
            setSingleLine(true)
        }

    private fun profiles(): List<JSONObject> {
        val ps = Store(this).snapshot().optJSONArray("profiles") ?: JSONArray()
        return (0 until ps.length()).map { ps.getJSONObject(it) }
    }

    private fun whenText(at: String) = runCatching {
        DateTimeFormatter.ofPattern("EEE d MMM, HH:mm")
            .withZone(ZoneId.systemDefault())
            .format(Instant.parse(at))
    }.getOrDefault(at)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        tab = savedInstanceState?.getString("tab") ?: "Focus"
        readInvite(intent)
        catalog = AppCatalog.read(this)
        val root = column().apply { setPadding(dp(20), dp(16), dp(20), dp(12)) }
        root.setOnApplyWindowInsetsListener { v, insets ->
            if (Build.VERSION.SDK_INT >= 30) {
                val bars = insets.getInsets(WindowInsets.Type.systemBars())
                v.setPadding(
                    dp(20) + bars.left,
                    dp(12) + bars.top,
                    dp(20) + bars.right,
                    dp(12) + bars.bottom,
                )
            }
            insets
        }
        val brand = row()
        brand.addView(
            ImageView(this).apply { setImageResource(R.drawable.bud_mark) },
            LinearLayout.LayoutParams(dp(24), dp(28)),
        )
        brand.addView(
            heading("bud", 26f).apply {
                Look.words(this, 1f, 720)
                setPadding(dp(6), 0, 0, 0)
            }
        )
        root.addView(brand)
        tabs = row()
        root.addView(
            tabs,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
                .apply { setMargins(0, dp(10), 0, dp(4)) },
        )
        content = column()
        root.addView(
            ScrollView(this).apply { addView(content) },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f),
        )
        setContentView(root)
        try {
            FirebaseMessaging.getInstance().token.addOnSuccessListener {
                Store(this).setPushToken(it)
                Sync.enqueue(this)
            }
        } catch (_: IllegalStateException) {
            // Built without Firebase: no push, periodic sync only.
        }
        Sync.schedulePeriodic(this)
        Sync.enqueue(this)
        render()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        readInvite(intent)
        if (::content.isInitialized) render()
    }

    private fun readInvite(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme != "bud" || data.host != "pair") return
        val server = data.getQueryParameter("server")?.trimEnd('/') ?: return
        val code = data.getQueryParameter("code") ?: return
        if (!server.startsWith("https://")) return
        if (Store(this).deviceId() != null) {
            AlertDialog.Builder(this)
                .setTitle("Already paired")
                .setMessage("This phone is paired with ${Store(this).server()}. Nothing was changed.")
                .setPositiveButton("OK", null)
                .show()
            return
        }
        invite = server to code
        tab = "Setup"
    }

    override fun onResume() {
        super.onResume()
        if (::content.isInitialized) {
            catalog = AppCatalog.read(this)
            Sync.enqueue(this)
            render()
            handler.removeCallbacks(tick)
            handler.postDelayed(tick, 15_000)
        }
    }

    override fun onPause() {
        handler.removeCallbacks(tick)
        super.onPause()
    }

    override fun onSaveInstanceState(state: Bundle) {
        state.putString("tab", tab)
        super.onSaveInstanceState(state)
    }

    // Text tabs with an underline for the current one, like the web navigation.
    private fun renderTabs() {
        tabs.removeAllViews()
        tabs.visibility = if (Store(this).deviceId() == null) View.GONE else View.VISIBLE
        listOf("Focus", "Profiles", "Setup").forEach { name ->
            val item =
                text(name, 16f, if (name == tab) R.color.ink else R.color.muted).apply {
                    setPadding(0, dp(8), 0, dp(8))
                    if (name == tab)
                        background =
                            android.graphics.drawable.LayerDrawable(
                                    arrayOf(android.graphics.drawable.ColorDrawable(color(R.color.live)))
                                )
                                .apply {
                                    setLayerGravity(0, Gravity.BOTTOM or Gravity.FILL_HORIZONTAL)
                                    setLayerHeight(0, dp(2))
                                }
                }
            item.setOnClickListener {
                tab = name
                render()
            }
            tabs.addView(
                item,
                LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                    )
                    .apply { setMargins(0, 0, dp(24), 0) },
            )
        }
    }

    private fun render() {
        content.removeAllViews()
        renderTabs()
        if (Store(this).deviceId() == null) {
            setup()
            return
        }
        when (tab) {
            "Profiles" -> profileList()
            "Setup" -> setup()
            else -> {
                focus()
                lastFocusSignature = focusSignature()
            }
        }
    }

    private fun card(
        title: String,
        description: String,
        actions: List<Pair<String, () -> Unit>> = emptyList(),
    ) {
        // A section between hairlines; the first action is the primary one.
        val box = column().apply { setPadding(0, dp(18), 0, dp(14)) }
        box.addView(heading(title, 20f))
        if (description.isNotEmpty()) box.addView(muted(description))
        if (actions.isNotEmpty()) {
            val buttons = if (actions.sumOf { it.first.length } > 32) column() else row()
            actions.forEachIndexed { i, (label, action) ->
                buttons.addView(if (i == 0) secondary(label, action) else link(label, action))
            }
            box.addView(buttons)
        }
        content.addView(rule())
        content.addView(box)
    }

    private fun focus() {
        val store = Store(this)
        val now = System.currentTimeMillis()
        val all = runCatching { store.sessions() }.getOrDefault(emptyList())
        val sessions = all.filter { it.raw.optString("status", "active") != "ended" && it.end > now }
        val active = sessions.filter { it.start <= now }
        val current = active.maxByOrNull { it.end }
        val fullyPaused = active.isNotEmpty() && Policy.activeRules(active, now).isEmpty()
        val resumeAt = active.flatMap { s ->
            val ps = s.raw.optJSONArray("pauses") ?: JSONArray()
            (0 until ps.length()).map { ps.getJSONObject(it) }.filter {
                Instant.parse(it.getString("startsAt")).toEpochMilli() <= now && Instant.parse(it.getString("endsAt")).toEpochMilli() > now
            }.map { Instant.parse(it.getString("endsAt")).toEpochMilli() }
        }.minOrNull()
        val next = sessions.filter { it.start > now }.minByOrNull { it.start }
        // The thesis: protected right now, and until when.
        val hero = column().apply { setPadding(0, dp(28), 0, dp(8)) }
        val top = row().apply { gravity = Gravity.TOP }
        top.addView(
            heading(
                when {
                    fullyPaused && resumeAt != null -> "Open briefly until ${clock(resumeAt)}."
                    current != null -> "Protected until ${clock(current.end)}."
                    next != null -> "Free until ${clock(next.start)}."
                    else -> "Ready when you are."
                },
                38f,
            ),
            LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
        )
        current?.let { top.addView(more(it, now)) }
        hero.addView(top)
        hero.addView(
            text(
                when {
                    current != null -> "${title(current)}, ${remaining(current.end - now)} to go."
                    next != null -> "Then ${title(next)}, in ${remaining(next.start - now)}."
                    else -> "Start here, or tell your assistant what your day looks like."
                },
                18f,
            )
        )
        if (current != null && Policy.activeRules(listOf(current), now).size < current.rules.size)
            hero.addView(
                text("Something is open briefly; focus resumes by itself.", 14f).apply {
                    setBackgroundColor(color(R.color.lime))
                    setTextColor(android.graphics.Color.rgb(22, 27, 25))
                    setPadding(dp(10), dp(4), dp(10), dp(4))
                }
            )
        hero.addView(
            DayTrackView(this).apply {
                bands = dayBands(all)
                this.now = java.time.LocalTime.now().toSecondOfDay() / 86400f
            },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(56)).apply { setMargins(0, dp(18), 0, dp(4)) },
        )
        val hours = row()
        for (h in listOf("00", "06", "12", "18"))
            hours.addView(mono(h, 11f).apply { setTextColor(color(R.color.faint)) }, LinearLayout.LayoutParams(0, -2, 1f))
        hero.addView(hours)
        if (current != null) {
            hero.addView(text("Looking to use one of those apps?", 16f).apply { setPadding(0, dp(20), 0, dp(4)) })
            hero.addView(muted("Tell your assistant what you need. We’re here to help you stay focused."))
            hero.addView(link("Talk to your assistant →") { openDashboard("assistant") })
        }
        hero.addView(button(if (current == null) "Start focusing" else "Start another block") { quickSession() })
        content.addView(hero)
        val left = steps().filter { !it.done && !it.optional }
        if (left.isNotEmpty())
            card(
                "Finish setup: ${left.size} step${if (left.size == 1) "" else "s"} left",
                "Next: ${left.first().title.lowercase()}. ${left.first().detail}",
                listOf(
                    "Continue setup" to
                        {
                            tab = "Setup"
                            render()
                        }
                ),
            )
        if (active.size > 1) {
            content.addView(heading("${active.size} blocks running", 22f).apply { setPadding(0, dp(16), 0, dp(4)) })
            for (s in active) {
                val line = row().apply { gravity = Gravity.CENTER_VERTICAL }
                line.addView(text("${title(s)} · until ${clock(s.end)}", 14f), LinearLayout.LayoutParams(0, -2, 1f))
                line.addView(more(s, now))
                content.addView(line)
            }
        }
        // Planned: a recurring schedule shows once, with its next time.
        val planned = sessions.filter { it.start > now }.sortedBy { it.start }
            .distinctBy { it.raw.optString("seriesId").ifEmpty { it.id } }
        if (planned.isNotEmpty()) {
            content.addView(rule())
            content.addView(heading("Planned", 22f).apply { setPadding(0, dp(18), 0, dp(4)) })
            for (s in planned) {
                val line = row().apply { gravity = Gravity.CENTER_VERTICAL; setPadding(0, dp(6), 0, dp(6)) }
                val info = column()
                info.addView(text(title(s), 16f))
                val repeats = s.raw.optString("seriesId").isNotEmpty()
                info.addView(
                    mono(
                        (if (repeats) "repeats; next " else "") + "${whenText(s.raw.getString("startsAt"))}–${clock(s.end)}",
                        13f,
                    ).apply { setTextColor(color(R.color.muted)) }
                )
                line.addView(info, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                line.addView(more(s, now, repeats))
                content.addView(line)
            }
        }
        content.addView(rule().apply { (layoutParams as LinearLayout.LayoutParams).topMargin = dp(18) })
        content.addView(muted(store.status(), 13f).apply { setPadding(0, dp(12), 0, 0) })
        val links = row()
        links.addView(link("Sync now") { work { Sync.fetch(this) } })
        links.addView(link("All devices") { openDashboard() })
        content.addView(links)
    }

    private fun clock(at: Long) =
        DateTimeFormatter.ofPattern("HH:mm").withZone(ZoneId.systemDefault()).format(Instant.ofEpochMilli(at))

    private fun remaining(ms: Long): String {
        val minutes = maxOf(1, (ms + 59_999) / 60_000)
        return when {
            minutes < 60 -> "$minutes min"
            minutes < 48 * 60 -> "${minutes / 60} h" + (if (minutes % 60 > 0) " ${minutes % 60} min" else "")
            else -> "${minutes / 1440} d" + (if ((minutes / 60) % 24 > 0) " ${(minutes / 60) % 24} h" else "")
        }
    }

    // Pausing or ending is possible but not invited: it sits behind "⋯".
    private fun more(s: Policy.Session, now: Long, schedule: Boolean = false) =
        text("⋯", 22f, R.color.muted).apply {
            setPadding(dp(14), 0, dp(4), 0)
            contentDescription = "More options"
            setOnClickListener { anchor ->
                val allowance = Store(this@MainActivity).snapshot().optJSONObject("allowance") ?: JSONObject()
                val started = s.start <= now
                val menu = PopupMenu(this@MainActivity, anchor)
                if (started)
                    menu.menu.add(0, 1, 0, "Short emergency brake · 2 min, once a day").isEnabled =
                        allowance.optBoolean("pauseAvailable", true)
                menu.menu.add(0, 2, 1, (if (schedule) "End schedule" else if (started) "End early" else "Cancel session") + " · once a week").isEnabled =
                    allowance.optBoolean("endAvailable", true)
                menu.menu.add(0, 3, 2, "Need one app? Talk to your assistant")
                menu.setOnMenuItemClickListener {
                    when (it.itemId) {
                        1 -> confirmChange(s, "pause")
                        2 -> confirmChange(s, "end", schedule)
                        3 -> openDashboard("assistant")
                    }
                    true
                }
                menu.show()
            }
        }

    // The session's goal, in the user's words, when one was given.
    private fun title(s: Policy.Session) =
        s.raw.optString("goal").ifEmpty {
            s.raw.optString("profileName", s.raw.optString("profileId"))
        }

    private fun quickSession() {
        val ps =
            profiles().filter { p ->
                val rs = p.getJSONArray("rules")
                (0 until rs.length()).any {
                    rs.getJSONObject(it).optString("kind") in
                        listOf("android_app", "android_feature", "web_domain", "web_path")
                }
            }
        if (ps.isEmpty()) {
            tab = "Profiles"
            render()
            return
        }
        AlertDialog.Builder(this)
            .setTitle("Choose a profile")
            .setItems(ps.map { it.getString("name") }.toTypedArray()) { _, i ->
                val durations =
                    listOf(
                        25 to "25 minutes",
                        50 to "50 minutes",
                        120 to "2 hours",
                        1440 to "1 day",
                        7200 to "5 days",
                        10080 to "7 days",
                    )
                AlertDialog.Builder(this)
                    .setTitle("How long?")
                    .setItems(durations.map { it.second }.toTypedArray()) { _, n ->
                        val now = Instant.now()
                        work {
                            Sync.action(
                                this,
                                "/device/sessions",
                                JSONObject()
                                    .put("profileId", ps[i].getString("id"))
                                    .put("startsAt", now.toString())
                                    .put(
                                        "endsAt",
                                        now.plusSeconds(durations[n].first * 60L).toString(),
                                    )
                                    .put("timeZone", ZoneId.systemDefault().id)
                                    .put("deviceIds", JSONArray(listOf(Store(this).deviceId())))
                                    .put("idempotencyKey", UUID.randomUUID().toString()),
                            )
                        }
                    }
                    .setNegativeButton("Cancel", null)
                    .show()
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun confirmChange(s: Policy.Session, action: String, schedule: Boolean = false) {
        AlertDialog.Builder(this)
            .setTitle(
                if (action == "pause") "Use your emergency brake?" else "Use your weekly early end?"
            )
            .setMessage(
                if (action == "pause")
                    "Every current block pauses on all your devices for two minutes as they sync, then resumes automatically. You get one emergency brake every 24 hours."
                else if (schedule)
                    "This ends the whole repeating schedule, including its running and future blocks, on all its devices. It uses your one early end every 7 days."
                else
                    "This ends the selected session on all its devices. You get one manual early end every 7 days. Your assistant can help with other changes."
            )
            .setPositiveButton(if (action == "pause") "Pause everything for 2 min" else if (schedule) "End schedule" else "End session") { _, _
                ->
                work {
                    Sync.action(
                        this,
                        if (schedule) "/device/change-schedule" else "/device/change-session",
                        JSONObject()
                            .put(if (schedule) "seriesId" else "sessionId", if (schedule) s.raw.getString("seriesId") else s.id)
                            .put("action", action)
                            .put(
                                "reason",
                                if (action == "pause") "Owner requested a short break"
                                else "Owner used the weekly early end",
                            )
                            .apply { if (action == "pause") put("minutes", 2) },
                    )
                }
            }
            .setNegativeButton("Keep focusing", null)
            .show()
    }

    private fun profileList() {
        content.addView(heading("Profiles", 32f).apply { setPadding(0, dp(24), 0, dp(4)) })
        content.addView(muted("What to block, chosen by name. Changes apply to new sessions."))
        content.addView(button("New profile") { editProfile(null) }.apply { (layoutParams as? LinearLayout.LayoutParams)?.setMargins(0, dp(16), 0, dp(24)) })
        for (p in profiles()) {
            val rs = p.getJSONArray("rules")
            val names =
                (0 until rs.length()).map {
                    val r = rs.getJSONObject(it)
                    when (r.getString("kind")) {
                        "android_app" ->
                            catalog.find { it.id == r.getString("packageId") }?.name
                                ?: "App on another device"
                        "android_feature" -> ShortVideo.label(r.optString("feature"))
                        "mac_app" -> "Mac app"
                        else -> r.optString("domain") + r.optString("pathPrefix", "")
                    }
                }
            val actions =
                mutableListOf<Pair<String, () -> Unit>>("Choose Android apps" to { editProfile(p) })
            if (p.optBoolean("canDeleteOnDevice"))
                actions.add(
                    "Delete profile" to
                        {
                            AlertDialog.Builder(this)
                                .setTitle("Delete ${p.getString("name")}?")
                                .setMessage("Existing sessions keep their targets.")
                                .setPositiveButton("Delete") { _, _ ->
                                    work {
                                        Sync.action(
                                            this,
                                            "/device/delete-profile",
                                            JSONObject().put("id", p.getString("id")),
                                        )
                                    }
                                }
                                .setNegativeButton("Cancel", null)
                                .show()
                        }
                )
            val id = p.getString("id")
            val unique = names.distinct()
            if (unique.size > 3) actions.add(0, (if (id in expandedProfiles) "Show fewer" else "Show all ${rs.length()} apps & sites") to {
                if (!expandedProfiles.add(id)) expandedProfiles.remove(id)
                render()
            })
            val shown = if (id in expandedProfiles) unique.joinToString("\n") else unique.take(3).joinToString(", ") + (if (unique.size > 3) " +${unique.size - 3} more" else "")
            card(p.getString("name"), shown, actions)
        }
        content.addView(rule())
        content.addView(link("Edit websites & Mac apps") { openDashboard() })
    }

    private fun editProfile(profile: JSONObject?) {
        val box = column()
        val name = field("Profile name").apply { setText(profile?.optString("name") ?: "") }
        box.addView(name)
        val search = field("Search apps")
        box.addView(search)
        val selected = mutableSetOf<String>()
        var reels = false
        profile?.optJSONArray("rules")?.let { rs ->
            for (i in 0 until rs.length()) {
                val r = rs.getJSONObject(i)
                if (r.optString("kind") == "android_app") selected.add(r.getString("packageId"))
                if (r.optString("kind") == "android_feature" && r.optString("feature") == "instagram_reels") reels = true
            }
        }
        val reelsBox =
            CheckBox(this).apply {
                text = "Instagram Reels only"
                isChecked = reels
            }
        box.addView(reelsBox)
        val apps = ListView(this)
        val rows = catalog.filter { it.id !in Policy.protectedPackages }
        var visible = rows
        val adapter =
            object : BaseAdapter() {
                override fun getCount() = visible.size

                override fun getItem(position: Int) = visible[position]

                override fun getItemId(position: Int) = position.toLong()

                override fun getView(position: Int, recycled: View?, parent: ViewGroup): View {
                    val app = visible[position]
                    return CheckBox(this@MainActivity).apply {
                        text = app.name
                        isChecked = app.id in selected
                        setPadding(dp(8), dp(4), dp(8), dp(4))
                        setOnCheckedChangeListener { _, checked ->
                            if (checked) selected.add(app.id) else selected.remove(app.id)
                        }
                    }
                }
            }
        apps.adapter = adapter
        box.addView(apps, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(290)))
        search.addTextChangedListener(
            object : android.text.TextWatcher {
                override fun beforeTextChanged(
                    s: CharSequence?,
                    start: Int,
                    count: Int,
                    after: Int,
                ) {}

                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                    visible = rows.filter {
                        it.name.contains(s?.toString() ?: "", ignoreCase = true)
                    }
                    adapter.notifyDataSetChanged()
                }

                override fun afterTextChanged(s: android.text.Editable?) {}
            }
        )
        val dialog =
            AlertDialog.Builder(this)
                .setTitle(if (profile == null) "New profile" else "Choose apps")
                .setView(box)
                .setPositiveButton("Save", null)
                .setNegativeButton("Cancel", null)
                .create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                if (name.text.toString().isBlank()) {
                    name.error = "Enter a name"
                    return@setOnClickListener
                }
                val save = {
                    dialog.dismiss()
                    work {
                        Sync.syncCatalog(this, true)
                        Sync.action(
                            this,
                            "/device/profiles",
                            JSONObject()
                                .put("id", profile?.getString("id") ?: UUID.randomUUID().toString())
                                .put("name", name.text.toString().trim())
                                .put("apps", JSONArray(selected.toList()))
                                .put("reels", reelsBox.isChecked),
                        )
                    }
                }
                if (Store(this).catalogSharing()) save() else catalogConsent(save)
            }
        }
        dialog.show()
    }

    private fun catalogConsent(after: () -> Unit) {
        AlertDialog.Builder(this)
            .setTitle("Share app names with your Bud server?")
            .setMessage(
                "Bud will send the names and IDs of launchable apps to your private server. Your dashboard and authorized assistants can then pick real apps. No app usage, messages, icons or screen content are sent. You can turn sharing off in Setup."
            )
            .setPositiveButton("Share app names") { _, _ ->
                Store(this).setCatalogSharing(true)
                after()
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun setup() {
        val store = Store(this)
        if (store.deviceId() == null) {
            val name = field("Phone name").apply { setText(Build.MODEL) }
            invite?.let { (server, code) ->
                content.addView(heading("Pair with your Bud server?", 30f).apply { setPadding(0, dp(24), 0, dp(4)) })
                content.addView(mono(Uri.parse(server).host ?: server, 16f))
                content.addView(
                    text(
                        "Only continue if you just created this pairing code in your own Bud dashboard. The server can then schedule blocks on this phone.",
                        14f,
                    )
                )
                content.addView(muted("Name for this phone", 13f))
                content.addView(name)
                content.addView(
                    button("Pair phone") {
                        work {
                            Sync.pair(this, server, code, name.text.toString().trim())
                            invite = null
                        }
                    }
                )
                content.addView(
                    link("Enter details manually") {
                        invite = null
                        render()
                    }
                )
                return
            }
            content.addView(heading("Pair this phone", 32f).apply { setPadding(0, dp(24), 0, dp(4)) })
            content.addView(
                text(
                    "In your Bud dashboard, open Devices and create a pairing code. Scan it with this phone’s camera and tap Open in Bud, or type the server and code here.",
                    14f,
                )
            )
            val server =
                field("Server (e.g. bud.example.workers.dev)").apply {
                    inputType = 17
                    setText(store.server() ?: "")
                }
            val code = field("Pairing code (e.g. QR82V-NQJR9)")
            listOf(server, code, name).forEach { content.addView(it) }
            content.addView(
                button("Pair phone") {
                    work {
                        Sync.pair(
                            this,
                            server.text.toString().trim(),
                            code.text.toString().trim(),
                            name.text.toString().trim(),
                        )
                    }
                }
            )
            return
        }
        val steps = steps()
        val left = steps.count { !it.done && !it.optional }
        content.addView(
            heading(if (left == 0) "Bud is ready." else "Set up Bud · $left step${if (left == 1) "" else "s"} left", 30f)
                .apply { setPadding(0, dp(24), 0, dp(12)) }
        )
        // Done steps shrink to one quiet line; what is left keeps a full section.
        steps.forEachIndexed { i, step ->
            if (step.done)
                content.addView(
                    row().apply {
                        addView(mono("✓", 15f).apply { setTextColor(color(R.color.live)); setPadding(0, dp(6), dp(12), dp(6)) })
                        addView(muted("${step.title} · ${step.detail}", 14f))
                    }
                )
            else
                card(
                    "${i + 1}. ${step.title}${if (step.optional) " (optional)" else ""}",
                    step.detail,
                    if (step.action == null) emptyList() else listOf(step.action),
                )
        }
        if (left == 0)
            content.addView(
                muted("Start a short block from Focus, then try a selected app and check it opens after the deadline.")
            )
        if (store.catalogSharing())
            content.addView(
                link("Stop sharing app names") {
                    work {
                        store.setCatalogSharing(false)
                        Sync.syncCatalog(this, true)
                    }
                }
            )
        content.addView(rule())
        content.addView(muted("Paired to ${store.server()}\n${store.status()}", 13f).apply { setPadding(0, dp(12), 0, 0) })
        content.addView(link("Open dashboard") { openDashboard() })
        content.addView(
            muted(
                "Bud 0.4.1 · Installed commitments expire locally. Keep blocking permissions enabled. Force-stopping Bud can stop new updates.",
                12f,
            )
        )
    }

    private fun notificationsAllowed() =
        Build.VERSION.SDK_INT < 33 ||
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED

    // The phone's setup in order; the Focus tab shows the same count.
    private fun steps(): List<Step> {
        val store = Store(this)
        val blocking = FocusAccessibilityService.current != null
        return listOf(
            Step("Paired", true, "Connected to ${Uri.parse(store.server() ?: "").host ?: store.server()}."),
            Step(
                "Allow blocking",
                blocking,
                if (blocking) "Bud can send blocked apps back to Home."
                else if (configuredBlocking())
                    "The permission is on but the service stopped. Switch Bud off and on again in Accessibility settings."
                else
                    "Bud needs Accessibility to notice which app is open. If Android says the setting is restricted, open Bud’s App info, tap ⋮ and choose Allow restricted settings, then try again.",
                "Turn on blocking" to
                    {
                        AlertDialog.Builder(this)
                            .setTitle("Allow Bud to block distractions?")
                            .setMessage(
                                "Bud uses Android accessibility to read the current app’s identity, visible Instagram interface IDs and the address bar in supported browsers. It checks these on your phone to block selected apps, Reels or websites and show your focus screen. Browser addresses and screen content are not uploaded or stored. Bud does not type into other apps or store messages. You can disable this permission in Android Settings."
                            )
                            .setPositiveButton("Continue to settings") { _, _ ->
                                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                            }
                            .setNegativeButton("Cancel", null)
                            .show()
                    },
            ),
            Step(
                "Allow precise alarms",
                Sync.canExact(this),
                if (Sync.canExact(this)) "Blocks start and end on time, even offline."
                else "So blocks start and end on time, even offline.",
                "Allow alarms" to
                    {
                        if (Build.VERSION.SDK_INT >= 31)
                            startActivity(
                                Intent(
                                    Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                                    Uri.parse("package:$packageName"),
                                )
                            )
                    },
            ),
            Step(
                "Allow notifications",
                notificationsAllowed(),
                if (notificationsAllowed()) "Bud can show focus notifications. New commands still need a successful sync."
                else "Optional: let Bud show focus notifications. This does not guarantee delivery of new commands.",
                "Allow notifications" to
                    {
                        if (Build.VERSION.SDK_INT >= 33)
                            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
                    },
                optional = true,
            ),
            Step(
                "Share app names",
                store.catalogSharing(),
                if (store.catalogSharing()) "You and your assistant can pick apps by name."
                else "Lets you and your assistant pick apps by name instead of IDs.",
                "Share app names" to { catalogConsent { work { Sync.syncCatalog(this, true) } } },
                optional = true,
            ),
        )
    }

    override fun onRequestPermissionsResult(code: Int, permissions: Array<String>, results: IntArray) {
        super.onRequestPermissionsResult(code, permissions, results)
        render()
    }

    private fun openDashboard(section: String = "") {
        Store(this).server()?.let { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(it + if (section.isEmpty()) "" else "/#$section"))) }
    }

    private fun work(action: () -> Unit) {
        if (busy) return
        busy = true
        render()
        Sync.executor.execute {
            var error: String? = null
            try {
                action()
            } catch (e: Exception) {
                error = e.message ?: "Could not complete this action"
                Store(this).setStatus(error)
            }
            runOnUiThread {
                busy = false
                render()
                error?.let {
                    AlertDialog.Builder(this)
                        .setTitle("Bud needs attention")
                        .setMessage(it)
                        .setPositiveButton("OK", null)
                        .show()
                }
            }
        }
    }
}
