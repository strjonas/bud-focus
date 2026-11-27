package dev.bud.app

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.view.View
import android.widget.TextView
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import org.json.JSONObject

/** Bud's type: Recursive, a casual sans for words and its monospace for times. */
object Look {
    private var font: Typeface? = null

    fun font(c: Context): Typeface =
        font ?: c.resources.getFont(R.font.recursive).also { font = it }

    fun words(t: TextView, casual: Float = 0.2f, weight: Int = 420) {
        t.typeface = font(t.context)
        t.fontVariationSettings = "'CASL' $casual, 'wght' $weight"
    }

    fun mono(t: TextView, weight: Int = 500) {
        t.typeface = font(t.context)
        t.fontVariationSettings = "'MONO' 1, 'wght' $weight"
        t.fontFeatureSettings = "tnum"
    }

    fun color(hex: String?, fallback: Int) =
        try {
            if (hex != null && Regex("^#[0-9a-fA-F]{6}$").matches(hex)) Color.parseColor(hex) else fallback
        } catch (_: Exception) {
            fallback
        }
}

/** A local day as bands, like packages/core/day.ts. Fractions of the day. */
data class Band(val from: Float, val to: Float, val open: Boolean)

fun dayBands(sessions: List<Policy.Session>, date: LocalDate = LocalDate.now()): List<Band> {
    val zone = ZoneId.systemDefault()
    val start = date.atStartOfDay(zone).toInstant().toEpochMilli()
    val end = date.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
    val frac = { t: Long -> ((t - start).toFloat() / (end - start)).coerceIn(0f, 1f) }
    val bands = mutableListOf<Band>()
    for (s in sessions) {
        if (s.raw.optString("status", "active") == "ended" || s.end <= start || s.start >= end) continue
        bands.add(Band(frac(s.start), frac(s.end), false))
        val pauses = s.raw.optJSONArray("pauses") ?: continue
        for (i in 0 until pauses.length()) {
            val p = pauses.getJSONObject(i)
            val a = maxOf(Instant.parse(p.getString("startsAt")).toEpochMilli(), s.start)
            val b = minOf(Instant.parse(p.getString("endsAt")).toEpochMilli(), s.end)
            if (b > start && a < end && b > a) bands.add(Band(frac(a), frac(b), true))
        }
    }
    return bands
}

/** The day track: hour grid, protected bands, brief openings and a needle for now. */
class DayTrackView(context: Context) : View(context) {
    var bands: List<Band> = emptyList()
        set(v) { field = v; invalidate() }
    var now: Float? = null
        set(v) { field = v; invalidate() }
    var lane = context.getColor(R.color.raised)
    var grid = context.getColor(R.color.rule)
    var protectedColor = context.getColor(R.color.live)
    var openColor = context.getColor(R.color.lime)
    var needleColor = context.getColor(R.color.ink)
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)

    override fun onDraw(canvas: Canvas) {
        val w = width.toFloat()
        val h = height.toFloat()
        val r = minOf(h / 2, 10 * resources.displayMetrics.density)
        canvas.save()
        val clip = android.graphics.Path().apply { addRoundRect(RectF(0f, 0f, w, h), r, r, android.graphics.Path.Direction.CW) }
        canvas.clipPath(clip)
        paint.color = lane
        canvas.drawRect(0f, 0f, w, h, paint)
        paint.color = grid
        for (i in 1 until 24) canvas.drawRect(w * i / 24 - 0.5f, 0f, w * i / 24 + 0.5f, h, paint)
        for (b in bands.sortedBy { it.open }) {
            paint.color = if (b.open) openColor else protectedColor
            val top = if (b.open) h * 0.3f else 0f
            canvas.drawRect(b.from * w, top, maxOf(b.to * w, b.from * w + 2), h - top, paint)
        }
        canvas.restore()
        now?.let {
            paint.color = needleColor
            val x = it * w
            val d = resources.displayMetrics.density
            canvas.drawRect(x - d, 0f, x + d, h, paint)
        }
    }
}

/** A slow breathing circle: in for four seconds, out for six. */
class BreathView(context: Context, private val ring: Int) : View(context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 2 * context.resources.displayMetrics.density
    }
    private val started = System.currentTimeMillis()

    override fun onDraw(canvas: Canvas) {
        val t = ((System.currentTimeMillis() - started) % 10_000) / 1000f
        val k = if (t < 4) t / 4 else 1 - (t - 4) / 6
        val eased = (0.5 - 0.5 * Math.cos(Math.PI * k)).toFloat()
        val max = minOf(width, height) / 2f - paint.strokeWidth
        paint.color = ring
        canvas.drawCircle(width / 2f, height / 2f, max * (0.6f + 0.4f * eased), paint)
        postInvalidateOnAnimation()
    }
}

/** The owner's block-screen style tokens from the last installed snapshot. */
fun blockScreen(c: Context): JSONObject = Store(c).snapshot().optJSONObject("blockScreen") ?: JSONObject()
