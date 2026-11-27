package dev.bud.app

import android.app.Activity
import android.content.Intent
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup
import android.view.WindowInsets
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/**
 * Shown instead of a blocked app or site: what this time is for, when it is
 * free again, and, for quick-open targets, the honest option to look briefly.
 * Same layout and style tokens as packages/core/blockscreen.ts.
 */
class BlockActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        safely()
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        setIntent(intent)
        safely()
    }

    // This screen shares a process with the blocking service: an error here
    // must never take blocking down, so it falls back to the home screen.
    private fun safely() {
        refreshSoon()
        try {
            render()
        } catch (_: Exception) {
            home()
        }
    }

    // Someone looking at this screen may just have been granted an exception
    // by their assistant. Fetch soon, so it arrives without push, at most
    // once per half minute however often the screen reappears.
    private fun refreshSoon() {
        val now = System.currentTimeMillis()
        if (now - lastRefresh < 30_000) return
        lastRefresh = now
        try {
            Sync.enqueue(this)
        } catch (_: Exception) {}
    }

    companion object {
        @Volatile private var lastRefresh = 0L
    }

    private fun dp(n: Int) = (n * resources.displayMetrics.density).toInt()

    private fun render() {
        val x = intent
        val theme = blockScreen(this)
        val bg = Look.color(theme.optString("background", ""), getColor(R.color.block_bg))
        val ink = Look.color(theme.optString("ink", ""), getColor(R.color.block_ink))
        val accent = Look.color(theme.optString("accent", ""), getColor(R.color.lime))
        val font = theme.optString("font", "grotesk")
        val motif = theme.optString("motif", "day")
        val until = x.getLongExtra("until", System.currentTimeMillis())
        val key = x.getStringExtra("key") ?: ""
        val quickMinutes = x.getIntExtra("quickMinutes", 0)
        val quickCooldown = x.getIntExtra("quickCooldown", 0)
        window.statusBarColor = bg
        window.navigationBarColor = bg

        val styleText = { t: TextView, casual: Float, weight: Int ->
            when (font) {
                "mono" -> Look.mono(t, weight)
                "serif" -> t.typeface = android.graphics.Typeface.SERIF
                "rounded" -> Look.words(t, 1f, weight)
                else -> Look.words(t, casual, weight)
            }
        }
        val text = { value: String, size: Float, alpha: Float, casual: Float, weight: Int ->
            TextView(this).apply {
                this.text = value
                textSize = size
                setTextColor(ink)
                this.alpha = alpha
                styleText(this, casual, weight)
                setPadding(0, dp(8), 0, dp(8))
            }
        }
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(bg)
            setPadding(dp(32), dp(32), dp(32), dp(32))
        }
        column.setOnApplyWindowInsetsListener { v, insets ->
            if (Build.VERSION.SDK_INT >= 30) {
                val bars = insets.getInsets(WindowInsets.Type.systemBars())
                v.setPadding(dp(32), dp(32) + bars.top, dp(32), dp(32) + bars.bottom)
            }
            insets
        }
        val target = x.getStringExtra("target")
        column.addView(text(if (target != null) "$target is waiting. This time is for" else "This time is for", 17f, 0.75f, 0.2f, 420))
        column.addView(text(x.getStringExtra("goal") ?: "Focus", 38f, 1f, 0.6f, 650))
        val full = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(44)).apply { setMargins(0, dp(16), 0, dp(16)) }
        when (motif) {
            "day" -> column.addView(
                DayTrackView(this).apply {
                    lane = (ink and 0x00FFFFFF) or 0x1A000000
                    grid = (ink and 0x00FFFFFF) or 0x14000000
                    protectedColor = (ink and 0x00FFFFFF) or 0x57000000
                    openColor = accent
                    needleColor = accent
                    bands = dayBands(Store(this@BlockActivity).sessions())
                    now = java.time.LocalTime.now().toSecondOfDay() / 86400f
                },
                full,
            )
            "breath" -> column.addView(BreathView(this, accent), LinearLayout.LayoutParams(dp(140), dp(140)).apply { setMargins(0, dp(16), 0, dp(16)) })
        }
        val clock = DateTimeFormatter.ofPattern("HH:mm").withZone(ZoneId.systemDefault()).format(Instant.ofEpochMilli(until))
        val left = maxOf(1, ((until - System.currentTimeMillis()) / 60_000).toInt())
        column.addView(text("Free again at $clock, in ${if (left < 60) "$left min" else "${left / 60} h ${left % 60} min"}.", 18f, 1f, 0.2f, 450))
        theme.optString("message").takeIf { it.isNotBlank() }?.let { column.addView(text(it, 17f, 0.9f, 0.4f, 420)) }
        val buttons = LinearLayout(this).apply { setPadding(0, dp(16), 0, 0) }
        val button = { label: String, primary: Boolean, enabled: Boolean, action: () -> Unit ->
            Button(this).apply {
                this.text = label
                isAllCaps = false
                textSize = 16f
                styleText(this, 0.3f, 620)
                // On the accent, use whichever of background or ink reads better.
                val onAccent = listOf(bg, ink).minByOrNull {
                    -Math.abs(android.graphics.Color.luminance(it) - android.graphics.Color.luminance(accent))
                }!!
                setTextColor(if (primary) onAccent else ink)
                background = GradientDrawable().apply {
                    setColor(if (primary) accent else 0)
                    setStroke(dp(2), accent)
                    cornerRadius = dp(10).toFloat()
                }
                stateListAnimator = null
                isEnabled = enabled
                alpha = if (enabled) 1f else 0.5f
                setPadding(dp(18), dp(12), dp(18), dp(12))
                setOnClickListener { action() }
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)
                    .apply { setMargins(0, 0, dp(12), 0) }
            }
        }
        buttons.addView(button("Back to it", true, true) { home() })
        if (quickMinutes > 0) {
            val cooling = QuickOpen.cooldownUntil(this, key, quickMinutes, quickCooldown) - System.currentTimeMillis()
            if (cooling > 0)
                buttons.addView(button("Open again in ${(cooling / 60_000) + 1} min", false, false) {})
            else
                buttons.addView(
                    button("Open for $quickMinutes min", false, true) {
                        // The policy may have changed while this screen was visible.
                        val current = Policy.activeRules(Store(this).sessions(), System.currentTimeMillis())
                        val matching = current.filter { Policy.key(it) == key }
                        val permission = Policy.permittedQuick(matching)
                        if (permission == null || QuickOpen.cooldownUntil(this, key, permission.getInt("minutes"), permission.getInt("cooldown")) > System.currentTimeMillis()) {
                            home(); return@button
                        }
                        val openUntil = QuickOpen.open(this, key, minOf(quickMinutes, permission.getInt("minutes")), maxOf(quickCooldown, permission.getInt("cooldown")))
                        FocusAccessibilityService.current?.checkAt(openUntil)
                        finish()
                    }
                )
        }
        column.addView(buttons)
        setContentView(FrameLayout(this).apply { addView(column, FrameLayout.LayoutParams(-1, -1)) })
        // Status bar icons readable on the theme's background (needs the window to exist).
        if (Build.VERSION.SDK_INT >= 30) {
            val light = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            window.insetsController?.setSystemBarsAppearance(
                if (android.graphics.Color.luminance(bg) > 0.5f) light else 0, light)
        }
    }

    private fun home() {
        startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        finish()
    }

    @Deprecated("Back leaves the blocked app, too.")
    override fun onBackPressed() = home()
}
