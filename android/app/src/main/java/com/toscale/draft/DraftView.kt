package com.toscale.draft

import android.annotation.SuppressLint
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.os.SystemClock
import android.util.Log
import android.view.MotionEvent
import android.view.View
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.math.BigDecimal
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.roundToLong
import kotlin.math.sin

/**
 * Draft mode's drawing surface: a see-through native view over the page. Pen down sets a line's
 * start, a dashed line follows the pen with its length, and pen up keeps the line solid and sends
 * it to JS ("ToScaleDraftLine"), which writes it into the note.
 *
 * It is native because a React Native view can't redraw on every pen move fast enough on e-ink,
 * and it turns on the e-ink service's enableFullUiAuto while it is on screen, without which a native
 * view lags too (both measured on the Nomad, 2026-12-03). Nothing here waits for JS during a stroke.
 *
 * Points are kept in screen pixels, which are page pixels while the page isn't zoomed.
 */
@SuppressLint("ViewConstructor")
class DraftView(private val reactContext: ReactContext) : View(reactContext) {
    /** Page scale 1:N, units ("ftin" or "mm") and page px per mm, for the length label. */
    var scaleN = 50.0
    var metric = false
    var pxPerMm = 1404 / 118.872

    /** Lengths snap to whole steps of this, in inches or mm; 0 turns it off. */
    var step = 0.0

    /** Directions within this many degrees of a multiple of 45 snap onto it. */
    var snapDeg = 4.0

    /**
     * The page's straight lines, as x0, y0, x1, y1 in turn, in page px: starts and ends snap to their
     * ends, or onto them anywhere along.
     */
    var pageSegs = DoubleArray(0)

    /** The drawing area: lines start left of [areaRight] and above [areaBottom], and stay inside. */
    var areaRight = 1305
    var areaBottom = 1773

    /** Width of drawn lines, in px. */
    var inkWidth = 6f
        set(value) {
            field = value
            solid.strokeWidth = max(2f, value)
        }

    /** Only the stylus draws; false lets a finger draw too (adb tests). */
    var penOnly = true

    private val dash = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.BLACK
        style = Paint.Style.STROKE
        strokeWidth = 3f
        pathEffect = DashPathEffect(floatArrayOf(12f, 8f), 0f)
    }
    private val solid = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.BLACK
        style = Paint.Style.STROKE
        strokeWidth = 6f
        strokeCap = Paint.Cap.ROUND
    }
    private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.BLACK
        style = Paint.Style.STROKE
        strokeWidth = 3f
    }
    private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.BLACK
        textSize = 34f
    }
    private val textBack = Paint().apply { color = Color.WHITE }
    private val guide = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.BLACK
        style = Paint.Style.STROKE
        strokeWidth = 2f
        pathEffect = DashPathEffect(floatArrayOf(3f, 9f), 0f)
    }

    private var active = false
    private var x0 = 0.0
    private var y0 = 0.0
    private var x1 = 0.0
    private var y1 = 0.0
    private var value = 0.0
    private var startSnapped = false
    private var endSnapped = false
    private var angleSnapped = false
    private var lengthSnapped = false
    /** The start or the end is on a line (not at its end). */
    private var startOnLine = false
    private var endOnLine = false

    /** The end the new end lines up with (straight across, down or at 45°), or null. */
    private var alignedTo: DoubleArray? = null
    private var moves = 0
    private var t0 = 0L

    /** Lines drawn in this session, x0 y0 x1 y1, shown solid until the view closes; their ends snap too. */
    private val drawn = mutableListOf<DoubleArray>()

    // Where the view sits on screen, to turn screen px into view px.
    private val at = IntArray(2)

    init {
        setBackgroundColor(Color.TRANSPARENT)
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        fullUiAuto(true)
    }

    override fun onDetachedFromWindow() {
        fullUiAuto(false)
        super.onDetachedFromWindow()
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        super.onLayout(changed, left, top, right, bottom)
        getLocationOnScreen(at)
    }

    /** The e-ink service's enableFullUiAuto, by reflection (it isn't in the public SDK). */
    private fun fullUiAuto(enable: Boolean) {
        try {
            val eink = context.getSystemService("eink") ?: context.applicationContext.getSystemService("eink")
            if (eink == null) {
                Log.i(TAG, "fullUiAuto($enable): no eink service")
                return
            }
            eink.javaClass.getMethod("enableFullUiAuto", Boolean::class.javaPrimitiveType).invoke(eink, enable)
            Log.i(TAG, "fullUiAuto($enable): ok")
        } catch (e: Throwable) {
            Log.i(TAG, "fullUiAuto($enable): ${e.javaClass.simpleName}")
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(e: MotionEvent): Boolean {
        val sx = e.rawX.toDouble()
        val sy = e.rawY.toDouble()
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                // The pen's tip is a stylus; injected input (adb) has no tool type. A finger or the
                // pen's eraser end never draws.
                val tool = e.getToolType(0)
                val pen = tool == MotionEvent.TOOL_TYPE_STYLUS || tool == MotionEvent.TOOL_TYPE_UNKNOWN
                if ((penOnly && !pen) || sx >= areaRight || sy >= areaBottom) {
                    Log.i(TAG, "down ignored: tool $tool at ${sx.toInt()},${sy.toInt()}")
                    return false
                }
                active = true
                moves = 0
                t0 = SystemClock.uptimeMillis()
                val end = nearestEnd(sx, sy, null)
                val on = if (end == null) nearestOnLine(sx, sy, false) else null
                val snap = end ?: on
                startSnapped = snap != null
                startOnLine = on != null
                x0 = snap?.get(0) ?: Math.round(sx).toDouble()
                y0 = snap?.get(1) ?: Math.round(sy).toDouble()
                aim(sx, sy)
                invalidate()
            }
            MotionEvent.ACTION_MOVE -> {
                if (!active) return false
                moves++
                aim(sx, sy)
                invalidate()
            }
            MotionEvent.ACTION_UP -> {
                if (!active) return false
                aim(sx, sy)
                active = false
                if (hypot(x1 - x0, y1 - y0) >= MIN_LINE_PX) {
                    drawn.add(doubleArrayOf(x0, y0, x1, y1))
                    send()
                }
                invalidate()
            }
            MotionEvent.ACTION_CANCEL -> {
                active = false
                invalidate()
            }
        }
        return true
    }

    /** Calls [f] with every line there is to snap to, x0 y0 x1 y1: the page's and this session's. */
    private inline fun eachSeg(f: (Double, Double, Double, Double) -> Unit) {
        var i = 0
        while (i + 3 < pageSegs.size) {
            f(pageSegs[i], pageSegs[i + 1], pageSegs[i + 2], pageSegs[i + 3])
            i += 4
        }
        for (l in drawn) f(l[0], l[1], l[2], l[3])
    }

    /** Calls [f] with every end there is to snap to. */
    private inline fun eachEnd(f: (Double, Double) -> Unit) {
        eachSeg { ax, ay, bx, by ->
            f(ax, ay)
            f(bx, by)
        }
    }

    /**
     * The nearest point on a line within [SNAP_PX] of (x, y), to the nearest pixel; null if none.
     * For an end ([awayFromStart]), points within [MIN_LINE_PX] of the start are skipped.
     */
    private fun nearestOnLine(x: Double, y: Double, awayFromStart: Boolean): DoubleArray? {
        var best: DoubleArray? = null
        var bestD = SNAP_PX
        eachSeg { ax, ay, bx, by ->
            val dx = bx - ax
            val dy = by - ay
            val len2 = dx * dx + dy * dy
            val t = if (len2 > 0) ((x - ax) * dx + (y - ay) * dy) / len2 else 0.0
            val px = ax + t.coerceIn(0.0, 1.0) * dx
            val py = ay + t.coerceIn(0.0, 1.0) * dy
            val d = hypot(px - x, py - y)
            if (d <= bestD && (!awayFromStart || hypot(px - x0, py - y0) >= MIN_LINE_PX)) {
                bestD = d
                best = doubleArrayOf(Math.round(px).toDouble(), Math.round(py).toDouble())
            }
        }
        return best
    }

    /**
     * Along the direction (ux, uy) from the start, the length at which the line crosses another
     * line, within [SNAP_PX] of [reach]: so a wall drawn straight across ends exactly on the wall it
     * meets. -1 if none.
     */
    private fun crossLength(ux: Double, uy: Double, reach: Double): Double {
        var best = -1.0
        var bestD = SNAP_PX
        eachSeg { ax, ay, bx, by ->
            val dx = bx - ax
            val dy = by - ay
            val den = ux * dy - uy * dx
            if (abs(den) > 1e-9) {
                val qx = ax - x0
                val qy = ay - y0
                val t = (qx * dy - qy * dx) / den
                val sAlong = (qx * uy - qy * ux) / den
                val d = abs(t - reach)
                if (sAlong >= 0.0 && sAlong <= 1.0 && t >= MIN_LINE_PX && d <= bestD) {
                    bestD = d
                    best = t
                }
            }
        }
        return best
    }

    /** An end within [SNAP_PX] of (x, y), nearest first, skipping [not]; null if none. */
    private fun nearestEnd(x: Double, y: Double, not: DoubleArray?): DoubleArray? {
        var best: DoubleArray? = null
        var bestD = SNAP_PX
        eachEnd { ex, ey ->
            if (not == null || ex != not[0] || ey != not[1]) {
                val d = hypot(ex - x, ey - y)
                if (d <= bestD) {
                    bestD = d
                    best = doubleArrayOf(ex, ey)
                }
            }
        }
        return best
    }

    /**
     * Along the direction (ux, uy) from the start, the length at which the end lines up with
     * another end, straight across or straight down, within [SNAP_PX] of [reach]; the end it lines
     * up with goes in [alignedTo]. So a rectangle's last corner lands under its first. -1 if none.
     */
    private fun alignedLength(ux: Double, uy: Double, reach: Double): Double {
        var best = -1.0
        var bestD = SNAP_PX
        alignedTo = null
        eachEnd { ex, ey ->
            if (ex != x0 || ey != y0) {
                for (t in doubleArrayOf(if (abs(ux) > 1e-6) (ex - x0) / ux else -1.0, if (abs(uy) > 1e-6) (ey - y0) / uy else -1.0)) {
                    val d = abs(t - reach)
                    if (t >= MIN_LINE_PX && d <= bestD) {
                        bestD = d
                        best = t
                        alignedTo = doubleArrayOf(ex, ey)
                    }
                }
            }
        }
        return best
    }

    /**
     * The length of a line whose end snapped onto another line, a line's end or a corner's line-up,
     * and sets [lengthSnapped]. The page's lines read back from the note a pixel or so from where
     * they were drawn: the Nomad stores inserted points stretched by about 0.1% and reads them back
     * as whole pixels, so a wall drawn at y 1500 reads back at 1501. A wall drawn between two such
     * walls then measured a pixel long, "18ft 0.32in" for 18ft at 1:96. So a flat or upright line
     * within that error of a whole number of length steps is that number of steps. Diagonals keep
     * the length they measure, 45° ones too: between corners, a 45° line is a square's diagonal,
     * almost never a whole number of steps (14ft square: 19ft 9.59in, not 19ft 10in). So does a line
     * further than that from a whole step.
     */
    private fun snappedValue(): Double {
        lengthSnapped = false
        val px = hypot(x1 - x0, y1 - y0)
        val measured = toValue(px)
        if (step <= 0 || px < 1) return measured
        val rad = atan2(y1 - y0, x1 - x0)
        val near = Math.round(rad / RIGHT_ANGLE) * RIGHT_ANGLE
        if (abs(sin(rad - near)) * px > ALIGNED_PX) return measured
        val k = Math.round(measured / step)
        if (k <= 0) return measured
        val tolerance = minOf(READBACK_PX + STRETCH * px, 0.4 * toPx(step))
        if (abs(px - toPx(k * step)) > tolerance) return measured
        lengthSnapped = true
        return k * step
    }

    /** Pixels to inches or mm at 1:[scaleN]. */
    private fun toValue(px: Double): Double {
        val mm = px / pxPerMm * scaleN
        return if (metric) mm else mm / MM_PER_IN
    }

    private fun toPx(v: Double): Double = (if (metric) v else v * MM_PER_IN) / scaleN * pxPerMm

    /**
     * Sets the end for a pen at (x, y), first match wins: onto a line end within reach; along a
     * 45°-step direction, where it crosses another line, then where it lines up with another end;
     * off those directions, onto the nearest point of a line within reach; else along the pen's
     * direction (snapped to 45° steps when close) at a whole number of length steps. The end is a
     * whole pixel, rounded away from the start as ToScale's Set does, so 45° lines stay at 45°.
     * A snapped end keeps its place; its length is tidied by [snappedValue].
     */
    private fun aim(rx: Double, ry: Double) {
        val x = rx.coerceIn(0.0, areaRight - 1.0)
        val y = ry.coerceIn(0.0, areaBottom - 1.0)
        alignedTo = null
        endOnLine = false
        val end = nearestEnd(x, y, doubleArrayOf(x0, y0))
        if (end != null && hypot(end[0] - x0, end[1] - y0) >= MIN_LINE_PX) {
            endSnapped = true
            angleSnapped = false
            x1 = end[0]
            y1 = end[1]
            value = snappedValue()
            return
        }
        endSnapped = false
        val dx = x - x0
        val dy = y - y0
        val len = hypot(dx, dy)
        if (len < 1) {
            angleSnapped = false
            lengthSnapped = false
            x1 = x0
            y1 = y0
            value = 0.0
            return
        }
        var rad = atan2(dy, dx)
        val deg = Math.toDegrees(rad)
        val near = Math.round(deg / 45.0) * 45.0
        angleSnapped = len > 20 && abs(deg - near) <= snapDeg
        if (angleSnapped) rad = Math.toRadians(near)
        val ux = cos(rad)
        val uy = sin(rad)
        lengthSnapped = false
        if (angleSnapped) {
            val c = crossLength(ux, uy, dx * ux + dy * uy)
            if (c > 0 && inside(x0 + roundAway(ux * c), y0 + roundAway(uy * c))) {
                endSnapped = true
                endOnLine = true
                x1 = x0 + roundAway(ux * c)
                y1 = y0 + roundAway(uy * c)
                value = snappedValue()
                return
            }
            val t = alignedLength(ux, uy, dx * ux + dy * uy)
            if (t > 0 && inside(x0 + roundAway(ux * t), y0 + roundAway(uy * t))) {
                x1 = x0 + roundAway(ux * t)
                y1 = y0 + roundAway(uy * t)
                value = snappedValue()
                return
            }
            alignedTo = null
        } else {
            val on = nearestOnLine(x, y, true)
            if (on != null) {
                endSnapped = true
                endOnLine = true
                x1 = on[0]
                y1 = on[1]
                value = snappedValue()
                return
            }
        }
        var lengthPx = len
        value = toValue(len)
        if (step > 0) {
            var k = Math.round(value / step)
            // Keep the end inside the drawing area.
            while (k > 0 && !inside(x0 + roundAway(ux * toPx(k * step)), y0 + roundAway(uy * toPx(k * step)))) k--
            if (k > 0) {
                value = k * step
                lengthPx = toPx(value)
                lengthSnapped = true
            }
        }
        x1 = x0 + roundAway(ux * lengthPx)
        y1 = y0 + roundAway(uy * lengthPx)
        if (!lengthSnapped) value = toValue(hypot(x1 - x0, y1 - y0))
    }

    private fun inside(x: Double, y: Double) = x >= 0 && y >= 0 && x < areaRight && y < areaBottom

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val ox = at[0].toFloat()
        val oy = at[1].toFloat()
        for (l in drawn) canvas.drawLine(l[0].toFloat() - ox, l[1].toFloat() - oy, l[2].toFloat() - ox, l[3].toFloat() - oy, solid)
        if (!active) return
        val ax = x0.toFloat() - ox
        val ay = y0.toFloat() - oy
        val bx = x1.toFloat() - ox
        val by = y1.toFloat() - oy
        canvas.drawLine(ax, ay, bx, by, dash)
        alignedTo?.let { canvas.drawLine(it[0].toFloat() - ox, it[1].toFloat() - oy, bx, by, guide) }
        if (startSnapped) canvas.drawCircle(ax, ay, RING_R, ring)
        if (endSnapped) canvas.drawCircle(bx, by, RING_R, ring)
        val label = liveLabel()
        val w = text.measureText(label)
        val tx = (bx + 28f).coerceAtMost(width - w - 12f).coerceAtLeast(8f)
        val ty = (by - 28f).coerceAtLeast(48f)
        canvas.drawRect(tx - 6f, ty - 34f, tx + w + 6f, ty + 10f, textBack)
        canvas.drawText(label, tx, ty, text)
    }

    /** The label ToScale will write, plus the angle when it isn't a multiple of 45°. */
    private fun liveLabel(): String {
        val base = labelText(value, metric)
        val deg = Math.toDegrees(atan2(-(y1 - y0), x1 - x0)).let { if (it < 0) it + 360 else it }
        val off45 = abs(deg / 45.0 - Math.round(deg / 45.0)) * 45.0
        return if (value > 0 && off45 > 0.5) "$base  ${Math.round(deg) % 360}°" else base
    }

    private fun send() {
        val map = Arguments.createMap()
        map.putDouble("x0", x0)
        map.putDouble("y0", y0)
        map.putDouble("x1", x1)
        map.putDouble("y1", y1)
        map.putDouble("value", value)
        map.putBoolean("startSnapped", startSnapped)
        map.putBoolean("endSnapped", endSnapped)
        map.putBoolean("angleSnapped", angleSnapped)
        map.putBoolean("lengthSnapped", lengthSnapped)
        map.putBoolean("aligned", alignedTo != null)
        map.putBoolean("startOnLine", startOnLine)
        map.putBoolean("endOnLine", endOnLine)
        map.putInt("moves", moves)
        map.putDouble("ms", (SystemClock.uptimeMillis() - t0).toDouble())
        reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(EVENT, map)
    }

    companion object {
        const val EVENT = "ToScaleDraftLine"
        private const val TAG = "ToScaleDraft"
        private const val MM_PER_IN = 25.4

        /** Ends this close (about 1.2 mm on screen) are snapped to. */
        private const val SNAP_PX = 14.0

        /** Shorter strokes are taps, not lines. */
        private const val MIN_LINE_PX = 12.0
        private const val RING_R = 12f

        /** 90°, in radians: [snappedValue] tidies flat and upright lines only. */
        private const val RIGHT_ANGLE = Math.PI / 2

        /**
         * A snapped line whose end is this far sideways of flat or upright still counts as flat or
         * upright: ends read back from the note can each be a pixel out.
         */
        private const val ALIGNED_PX = 2.0

        /** The read-back error in a snapped length, in px: a pixel at either end, rounded, plus [STRETCH]. */
        private const val READBACK_PX = 1.2

        /** The insert stretch (about 0.1%, up to 0.13% across the page), as a share of the length. */
        private const val STRETCH = 0.0015

        /** Round half away from zero, as geometry.ts's resizeLine does. */
        fun roundAway(v: Double): Double = Math.signum(v) * Math.round(abs(v))

        /** labels.ts's labelText for kinds 'ftin' and 'mm': "10ft 2.5in", "6in", "10ft", "250mm". */
        fun labelText(value: Double, metric: Boolean): String {
            if (metric) return "${num(Math.round(value * 100) / 100.0)}mm"
            val hundredths = (value * 100).roundToLong()
            val ft = floor(hundredths / 1200.0).toLong()
            val inches = (hundredths - ft * 1200) / 100.0
            if (ft == 0L) return "${num(inches)}in"
            return if (inches == 0.0) "${ft}ft" else "${ft}ft ${num(inches)}in"
        }

        /** A number as JS prints it: no trailing zeros, no exponent. */
        private fun num(v: Double): String = BigDecimal.valueOf(v).stripTrailingZeros().toPlainString().let { if (it == "-0") "0" else it }
    }
}
