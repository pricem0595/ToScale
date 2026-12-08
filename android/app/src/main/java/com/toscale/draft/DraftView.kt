package com.toscale.draft

import android.annotation.SuppressLint
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.os.SystemClock
import android.util.Log
import android.view.MotionEvent
import android.view.View
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.ReadableMap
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
 * start, a dashed line follows the pen with its length, and pen up keeps the line and sends it to
 * JS ("ToScaleDraftLine"), which places its label and gives it back to draw ([labels]). Nothing goes
 * into the note until Done: until then this view is all there is of the session. With the [LINE]
 * tool the line it keeps is solid; with [DASHED] it stays dashed like the line that followed the
 * pen, and its dashes go to JS too, so the note gets the dashes shown here. With [DOOR] a line starts on another line's end (the
 * hinge) and is locked 45° or 135° off that line's way on, to either side: on pen up it stays solid,
 * at half width, and a dotted arc swings 45° from its free end to the line, where it would go on
 * (45°) or back onto the line itself (135°) ([arcDots]). With [TRIM] a tap on a line takes out the
 * part of it between the nearest places either side where other lines cross it or end on it, or
 * doors shut on it ([trimAt]): a line of this session is split here, and a line already on the page
 * is painted over where it goes until Done changes it ([pageSegs], [segW]); with [extend] on (0.16.0)
 * a tap goes to JS instead ("ToScaleDraftExtend"), which extends the line there to the next one ahead
 * and gives back the edit ([applyEdit]). [RECT], [POLYGON] and
 * [CIRCLE] draw a rectangle corner to corner, a regular polygon from its centre to a corner ([sides]
 * of them), and a circle from its centre, sized in whole length steps; the shapes' sides are lines
 * like any other. With [OFFSET] a press on a line or circle and a drag makes a parallel copy a whole
 * number of steps off ([aimOffset]). With [DIM] a tap goes to JS ("ToScaleDraftDim"), which opens a
 * keypad for the label there and gives back the edit ([applyEdit]): lines and circles moved or
 * resized, a page's one painted over where it was until Done changes it. With [MEASURE] a drag
 * between two points that snap reads the distance (and the angle between, or the gap across, the
 * lines it starts and ends on), and a tap reads a line's length or a circle's diameter; it draws
 * nothing ([measureNow]). With [AREA] a tap goes to JS, which labels the shape round it with its
 * area ([applyEdit] makes that an Undo step with nothing drawn). With [SELECT] (0.14.0) a tap or a
 * box goes to JS, which keeps the selection and gives back its lines and circles to frame
 * ([selSegs], [selCircles]); with a command armed in the bar ([command]), a drag from a point to
 * where it goes, snapped as a line is, carries it out (for Array, 0.14.1, it is the spacing, and JS
 * asks how many; for Mirror, 0.15.0, the line it mirrors across), its ghost following the pen, and
 * JS gives back the edit ([applyEdit]). With Rotate armed, a tap is the point to turn about, snapped
 * as a line's start is (JS asks the angle). With [CORNER] (0.16.0) a tap goes to JS
 * ("ToScaleDraftCorner"), which frames the two lines that meet there ([selSegs]), asks the radius or
 * chamfer, and gives back the edit ([applyEdit]). Ends and corners snap to lines' ends, midpoints and
 * crossings ([snapAt]). It also takes the taps on
 * Draft's toolbar, whose icons React Native draws under it ([toolRects]), and frames the tool in
 * use; on its Undo button ([undoRect]), which takes the last line or trim back ([undo]); and on its
 * gear ([gearRect]), which asks JS for the settings card.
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
        set(value) {
            field = value
            pointsCache = null
        }

    /** Where the page's doors shut, x y in turn: ends to snap to, like a kept door's [Kept.shut]. */
    var pageEnds = DoubleArray(0)

    /**
     * The page's circles, x y r w in turn (centre, radius and ink width, in px): their centres and
     * quarter points snap like ends, lines snap onto them and Trim cuts where they cross a line.
     */
    var pageCircles = DoubleArray(0)
        set(value) {
            field = value
            pointsCache = null
        }

    /** How many sides [POLYGON] draws. */
    var sides = 6
        set(value) {
            field = value.coerceIn(3, 12)
            invalidate()
        }

    /**
     * Each of [pageSegs]' lines' ink width in px, or 0 if unknown (a dashed line's dashes joined up):
     * a line Trim cuts is painted over that wide where it goes, and lines are drawn again that wide
     * where what was painted over crossed them ([drawCuts]).
     */
    var segW = DoubleArray(0)
        set(value) {
            field = value
            invalidate()
        }

    /** Which of [pageSegs]' lines Trim may cut (1), not a dashed line or a door's leaf (0). */
    var segTrim = IntArray(0)

    /**
     * Labels to paint over, as [labels] are given: the old labels of page lines Trim cut, whose new
     * labels Done writes in their place. Only their text is painted over.
     */
    var masks: List<Label> = emptyList()
        set(value) {
            field = value
            invalidate()
        }

    /** The drawing area: lines start left of [areaRight] and above [areaBottom], and stay inside. */
    var areaRight = 1305
    var areaBottom = 1773

    /** Width of drawn lines, in px. */
    var inkWidth = 6f
        set(value) {
            field = value
            solid.strokeWidth = max(2f, value)
            leaf.strokeWidth = max(1f, value / 2)
        }

    /** Only the stylus draws; false lets a finger draw too (adb tests). */
    var penOnly = true

    /**
     * The settings card is up, or Done was tapped: touches are ignored, as lines drawn now wouldn't
     * be written.
     */
    var locked = false

    /**
     * The e-ink service's fast mode ([fullUiAuto]) while this view is on screen. JS turns it off
     * while its settings card is up, so the card refreshes as React Native views always have.
     */
    var fastInk = true
        set(value) {
            if (field != value) {
                field = value
                if (isAttachedToWindow) fullUiAuto(value)
            }
        }

    /**
     * The toolbar's tool boxes, x0 y0 x1 y1 in turn in screen px, one per tool in [TOOL_NAMES]
     * order. React Native draws the icons under this view; this view frames the tool in use and
     * takes the taps, so a tool changes at once even while JS waits on the note.
     */
    var toolRects = IntArray(0)
        set(value) {
            field = value
            invalidate()
        }

    /**
     * Draft's Undo button, x0 y0 x1 y1 in screen px. React Native draws it under this view, which
     * takes its taps and greys it while this session has nothing to undo.
     */
    var undoRect = IntArray(0)
        set(value) {
            field = value
            invalidate()
        }

    /**
     * The gear (0.12.0), x0 y0 x1 y1 in screen px. React Native draws it under this view, which takes
     * its taps and tells JS ([GEAR_EVENT]), which shows the settings card.
     */
    var gearRect = IntArray(0)

    /**
     * A label of the session, drawn as the note will draw it once Done writes it: [text] in a box
     * [l] [t] [r] [b] (screen px), at the TextBox textAlign [align] (0 left, 1 centre, 2 right),
     * centred down. [id] is its line's. A circle's has its [leader], x0 y0 x1 y1 in turn, drawn in
     * the dashes' ink as the note will.
     */
    class Label(val id: Int, val text: String, val l: Float, val t: Float, val r: Float, val b: Float, val align: Int, val leader: DoubleArray? = null)

    /** The session's labels, from JS (store.ts DraftLabel). [undo] drops the undone line's at once. */
    var labels: List<Label> = emptyList()
        set(value) {
            field = value
            invalidate()
        }

    /**
     * Select's selection (0.14.0), from JS: its lines, x0 y0 x1 y1 in turn, and circles, x y r in
     * turn, each framed with a dotted outline while Select is the tool, and drawn as the ghost that
     * follows a command's drag.
     */
    var selSegs = DoubleArray(0)
        set(value) {
            field = value
            invalidate()
        }
    var selCircles = DoubleArray(0)
        set(value) {
            field = value
            invalidate()
        }

    /** What a drag with Select does, armed in JS's bar: "move", "copy", or "" (a drag boxes). */
    var command = ""

    /** Trim extends lines instead (0.16.0, the bar's Trim | Extend): its taps go to JS. */
    var extend = false

    /** The tool in use, an index into [TOOL_NAMES]: [LINE], [DASHED], [DOOR] or [TRIM]. */
    private var tool = LINE

    /** The line that follows the pen, and the look a dashed line keeps. */
    private val dash = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.BLACK
        style = Paint.Style.STROKE
        strokeWidth = DASH_W
        pathEffect = DashPathEffect(floatArrayOf(DASH_PX.toFloat(), GAP_PX.toFloat()), 0f)
    }
    /** A kept dashed line's dashes, drawn as the note draws them: see [dashLayout]. */
    private val dashInk = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.BLACK
        style = Paint.Style.STROKE
        strokeWidth = DASH_W
        strokeCap = if (DASH_ROUND_ENDS) Paint.Cap.ROUND else Paint.Cap.BUTT
    }
    private val solid = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.BLACK
        style = Paint.Style.STROKE
        strokeWidth = 6f
        strokeCap = Paint.Cap.ROUND
    }
    /** A kept line or circle with an ink width of its own ([Kept.w]). */
    private val own = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.BLACK
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }
    /** A door's leaf: [solid] at half width. */
    private val leaf = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.BLACK
        style = Paint.Style.STROKE
        strokeWidth = 3f
        strokeCap = Paint.Cap.ROUND
    }
    /** The page's lines, drawn again where what Trim painted over crossed them: see [drawCuts]. */
    private val pageInk = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.BLACK
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }
    /** Paints over what Trim took out of the page's lines, and their old labels: see [drawCuts]. */
    private val blank = Paint().apply {
        color = Color.WHITE
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.BUTT
    }
    private val blankFill = Paint().apply {
        color = Color.WHITE
        style = Paint.Style.FILL
    }
    /** Greys the Undo button: white two thirds of the way over its icon. */
    private val dim = Paint().apply {
        color = Color.argb(170, 255, 255, 255)
        style = Paint.Style.FILL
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
    /** A kept line's label: the note's text box font, labels.ts LABEL_FONT. */
    private val labelInk = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.BLACK
        textSize = LABEL_TEXT_PX
    }
    private val frame = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.BLACK
        style = Paint.Style.STROKE
        strokeWidth = FRAME_W
    }
    private val guide = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.BLACK
        style = Paint.Style.STROKE
        strokeWidth = 2f
        pathEffect = DashPathEffect(floatArrayOf(3f, 9f), 0f)
    }
    /** Select's frame round what is selected: dotted, black, as e-ink's fast mode shows no grey. */
    private val halo = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.BLACK
        style = Paint.Style.STROKE
        strokeWidth = 2f
        pathEffect = DashPathEffect(floatArrayOf(6f, 5f), 0f)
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

    /** What the start and the end snapped to, for their marks: [SNAP_END] etc., or -1. */
    private var startMark = -1
    private var endMark = -1

    /** The end the new end lines up with (straight across, down or at 45°), or null. */
    private var alignedTo: DoubleArray? = null
    private var moves = 0
    private var t0 = 0L

    /**
     * A line kept in this session, x0 y0 x1 y1 ([seg]), shown until the view closes; its ends snap
     * too. [id] goes to JS with it. A dashed one has its [dashes]. A door's line is its leaf, drawn
     * with [leaf]: it has its [arc] dots (shown, never snapped to) and where it shuts ([shut]), an end
     * to snap to so the wall can go on there. A piece Trim left of the page's line [page] (an index
     * into [pageSegs]; -1 for others) isn't drawn: the note shows it. [w] is its ink width when it
     * isn't the note's pen's (an offset of a page line), else 0. A circle has [circ] (x y r) and
     * its centre as [seg]; it is never a line. A page line Dim moved or resized is [moved]: it is
     * drawn (in [w]) where it now goes, and where it was is painted over until Done moves it.
     */
    private class Kept(
        val id: Int,
        val seg: DoubleArray,
        val dashes: DoubleArray?,
        val arc: DoubleArray?,
        val shut: DoubleArray?,
        val page: Int = -1,
        val w: Double = 0.0,
        val circ: DoubleArray? = null,
        val moved: Boolean = false,
    )

    /** The lines there are now, of this session and pieces of the page's that Trim cut. */
    private val kept = mutableListOf<Kept>()
    private var nextId = 1

    /** The page's lines Trim cut or Dim changed ([pageSegs] indices): what's left of them is in [kept] instead. */
    private val cutPages = mutableSetOf<Int>()

    /** The page's circles Dim changed ([pageCircles] indices, by 4): painted over; their new selves are in [kept]. */
    private val cutCircles = mutableSetOf<Int>()

    /**
     * One step for Undo: a line drawn, a shape, a trim or a Dim. [added] went into [kept] and
     * [removed] came out; [cutPages] and [cutCircles] are the page's lines and circles it first took
     * out. [id] goes to JS with it, and with its undo.
     */
    private class Action(
        val id: Int,
        val added: List<Kept>,
        val removed: List<Kept>,
        val cutPages: List<Int> = emptyList(),
        val cutCircles: List<Int> = emptyList(),
    )

    /** This session's steps, oldest first: Undo takes back the last. */
    private val history = mutableListOf<Action>()

    /**
     * What Trim takes out for the pen where it is: from [lo] to [hi] px along line [seg] ([len] px
     * long), the kept line [k] or else the page's line [page], [w] px of ink wide.
     */
    private class Cut(val k: Kept?, val page: Int, val seg: DoubleArray, val len: Double, val lo: Double, val hi: Double, val w: Double)

    /** Trim's pen is down, and what it would take out there (or null: no line). */
    private var trimming = false
    private var cut: Cut? = null

    /**
     * Select's pen is down: a command's drag from [x0] [y0] to [x1] [y1] ([dragging]), or a box from
     * [downX] [downY] to [penX] [penY] ([boxing]), or a tap if it lifts first.
     */
    private var dragging = false
    private var boxing = false

    /** Measure's pen is down: from [x0] [y0] to [x1] [y1], reading [measureText]. */
    private var measuring = false
    /** What Measure read last, x0 y0 x1 y1, shown with [measureText] until the pen next goes down. */
    private var measured: DoubleArray? = null
    private var measureText = ""
    private var downX = 0.0
    private var downY = 0.0

    /** The tool of the shape or offset being drawn ([RECT], [POLYGON], [CIRCLE], [OFFSET]), or -1. */
    private var shapeTool = -1
    /** Where the pen is, for the live label. */
    private var penX = 0.0
    private var penY = 0.0
    /** The point the end snapped to ([endMark]), for its mark. */
    private var markX = 0.0
    private var markY = 0.0
    /** A rectangle's sides (its corners are [x0] [y0] and [x1] [y1]), as lengths. */
    private var rectW = 0.0
    private var rectH = 0.0
    /** A polygon's corners, x y in turn, and its side as a length. */
    private var verts = DoubleArray(0)
    private var polyValue = 0.0
    /** A circle's radius in px (its centre is [x0] [y0]), and its diameter as a length. */
    private var radius = 0.0
    private var circValue = 0.0

    /**
     * What Offset copies: the kept line or circle [k], else the page's line [page] or circle
     * [circle] (indices into [pageSegs] and [pageCircles]); its line [seg] or circle [circ]; whether
     * it is dashed; its ink width ([w], 0 for the note's pen).
     */
    private class Source(val k: Kept?, val page: Int, val circle: Int, val seg: DoubleArray?, val circ: DoubleArray?, val dashed: Boolean, val w: Double)
    private var offSrc: Source? = null
    /** The copy for the pen where it is, a line or a circle, and how far off it is as a length. */
    private var offSeg: DoubleArray? = null
    private var offCirc: DoubleArray? = null
    private var offValue = 0.0

    /**
     * Midpoints of lines and points where lines (and circles) cross, x y kind in turn ([SNAP_MID],
     * [SNAP_CROSS]), made when first needed after the lines change ([snapPoints]).
     */
    private var pointsCache: DoubleArray? = null

    /**
     * The stroke is a door: its hinge's lines' ways on (unit x, y); the way from the hinge to where
     * the door shuts, the arc's end (the way on at 45°, back along the line at 135°); its length.
     */
    private var doorStroke = false
    private var doorWays: List<DoubleArray> = emptyList()
    private var doorShut = doubleArrayOf(1.0, 0.0)
    private var doorLen = 0.0

    /** A hint by the pen (a door started off a line's end), cleared after [HINT_MS]. */
    private var hint: String? = null
    private var hintX = 0f
    private var hintY = 0f
    private val clearHint = Runnable {
        hint = null
        invalidate()
    }

    // Where the view sits on screen, to turn screen px into view px.
    private val at = IntArray(2)

    init {
        setBackgroundColor(Color.TRANSPARENT)
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        current = java.lang.ref.WeakReference(this)
        if (fastInk) fullUiAuto(true)
    }

    override fun onDetachedFromWindow() {
        if (current?.get() === this) current = null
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
        if (locked) {
            if (active || trimming || measuring || dragging || boxing) {
                active = false
                trimming = false
                measuring = false
                dragging = false
                boxing = false
                cut = null
                shapeTool = -1
                invalidate()
            }
            return true
        }
        val sx = e.rawX.toDouble()
        val sy = e.rawY.toDouble()
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                // A tool box, and Undo, take a pen or a finger.
                if (undoRect.size == 4 && sx >= undoRect[0] && sy >= undoRect[1] && sx < undoRect[2] && sy < undoRect[3]) {
                    undo()
                    return true
                }
                if (gearRect.size == 4 && sx >= gearRect[0] && sy >= gearRect[1] && sx < gearRect[2] && sy < gearRect[3]) {
                    emit(GEAR_EVENT, Arguments.createMap())
                    return true
                }
                val hit = toolAt(sx, sy)
                if (hit >= 0) {
                    if (hit != tool) {
                        tool = hit
                        measured = null
                        invalidate()
                        sendTool()
                    }
                    return true
                }
                // The pen's tip is a stylus; injected input (adb) has no tool type. A finger or the
                // pen's eraser end never draws.
                val type = e.getToolType(0)
                val pen = type == MotionEvent.TOOL_TYPE_STYLUS || type == MotionEvent.TOOL_TYPE_UNKNOWN
                if ((penOnly && !pen) || sx >= areaRight || sy >= areaBottom) {
                    Log.i(TAG, "down ignored: tool $type at ${sx.toInt()},${sy.toInt()}")
                    return false
                }
                measured = null
                if (tool == MEASURE) {
                    measuring = true
                    moves = 0
                    downX = sx
                    downY = sy
                    t0 = SystemClock.uptimeMillis()
                    setStart(sx, sy)
                    aimMeasure(sx, sy)
                    invalidate()
                    return true
                }
                if (tool == SELECT) {
                    moves = 0
                    t0 = SystemClock.uptimeMillis()
                    downX = sx
                    downY = sy
                    penX = sx
                    penY = sy
                    if (command.isNotEmpty() && (selSegs.isNotEmpty() || selCircles.isNotEmpty())) {
                        // The command's drag: from a point snapped as a line's start to where it
                        // goes, snapped as a line's end; the selection's ghost follows. Rotate's
                        // is a tap, its point snapped as a line's start, following the pen.
                        dragging = true
                        doorStroke = false
                        shapeTool = -1
                        if (command == "rotate") {
                            aimPivot(sx, sy)
                        } else {
                            setStart(sx, sy)
                            aim(sx, sy)
                        }
                    } else {
                        boxing = true
                    }
                    invalidate()
                    return true
                }
                if (tool == DIM || tool == AREA || tool == CORNER || (tool == TRIM && extend)) {
                    // JS finds the label (Dim), the shape (Area), the line to extend (Trim's Extend)
                    // or the corner (Corner) under the pen, or calls [hint].
                    val map = Arguments.createMap()
                    map.putDouble("x", sx)
                    map.putDouble("y", sy)
                    emit(
                        when (tool) {
                            DIM -> DIM_EVENT
                            AREA -> AREA_EVENT
                            CORNER -> CORNER_EVENT
                            else -> EXTEND_EVENT
                        },
                        map,
                    )
                    return true
                }
                if (tool == TRIM) {
                    // What would go shows while the pen is down; it goes when the pen lifts.
                    trimming = true
                    t0 = SystemClock.uptimeMillis()
                    cut = trimAt(sx, sy)
                    invalidate()
                    return true
                }
                if (tool == RECT || tool == POLYGON || tool == CIRCLE) {
                    startShape(sx, sy)
                    return true
                }
                if (tool == OFFSET) {
                    val src = offsetSource(sx, sy)
                    if (src == null) {
                        showHint("Press on a line or circle, then drag", sx, sy)
                        return true
                    }
                    offSrc = src
                    shapeTool = OFFSET
                    doorStroke = false
                    active = true
                    moves = 0
                    t0 = SystemClock.uptimeMillis()
                    aimShape(sx, sy)
                    invalidate()
                    return true
                }
                if (tool == DOOR) {
                    val hinge = hingeAt(sx, sy)
                    if (hinge == null) {
                        showHint("Start a door on a line's end", sx, sy)
                        return true
                    }
                    doorStroke = true
                    shapeTool = -1
                    startMark = SNAP_END
                    doorWays = hinge.ways
                    active = true
                    moves = 0
                    t0 = SystemClock.uptimeMillis()
                    startSnapped = true
                    startOnLine = false
                    x0 = hinge.x
                    y0 = hinge.y
                    aimDoor(sx, sy)
                    invalidate()
                    return true
                }
                doorStroke = false
                shapeTool = -1
                active = true
                moves = 0
                t0 = SystemClock.uptimeMillis()
                setStart(sx, sy)
                aim(sx, sy)
                invalidate()
            }
            MotionEvent.ACTION_MOVE -> {
                if (dragging) {
                    moves++
                    if (command == "rotate") aimPivot(sx, sy) else aim(sx, sy)
                    invalidate()
                    return true
                }
                if (boxing) {
                    moves++
                    penX = sx.coerceIn(0.0, areaRight - 1.0)
                    penY = sy.coerceIn(0.0, areaBottom - 1.0)
                    invalidate()
                    return true
                }
                if (measuring) {
                    moves++
                    aimMeasure(sx, sy)
                    invalidate()
                    return true
                }
                if (trimming) {
                    cut = trimAt(sx, sy)
                    invalidate()
                    return true
                }
                if (!active) return false
                moves++
                if (shapeTool >= 0) aimShape(sx, sy) else if (doorStroke) aimDoor(sx, sy) else aim(sx, sy)
                invalidate()
            }
            MotionEvent.ACTION_UP -> {
                if (dragging && command == "rotate") {
                    aimPivot(sx, sy)
                    dragging = false
                    sendSelect(command)
                    invalidate()
                    return true
                }
                if (dragging) {
                    aim(sx, sy)
                    dragging = false
                    if (hypot(sx - downX, sy - downY) < MIN_LINE_PX) {
                        val how = when (command) {
                            "copy" -> "Drag from a point to where the copy goes"
                            "array" -> "Drag from a point to where the next copy goes"
                            "mirror" -> "Drag the line to mirror across"
                            else -> "Drag from a point to where it goes"
                        }
                        showHint(how, sx, sy)
                    } else if (x1 != x0 || y1 != y0) {
                        sendSelect(command)
                    }
                    invalidate()
                    return true
                }
                if (boxing) {
                    boxing = false
                    penX = sx.coerceIn(0.0, areaRight - 1.0)
                    penY = sy.coerceIn(0.0, areaBottom - 1.0)
                    sendSelect(if (hypot(sx - downX, sy - downY) < MIN_LINE_PX) "tap" else "box")
                    invalidate()
                    return true
                }
                if (measuring) {
                    measuring = false
                    if (hypot(sx - downX, sy - downY) < MIN_LINE_PX) measureAt(sx, sy) else {
                        aimMeasure(sx, sy)
                        measured = doubleArrayOf(x0, y0, x1, y1)
                        sendMeasure("drag")
                    }
                    invalidate()
                    return true
                }
                if (trimming) {
                    trimming = false
                    val c = trimAt(sx, sy)
                    cut = null
                    if (c == null) showHint("Tap a line to trim it", sx, sy) else trim(c)
                    invalidate()
                    return true
                }
                if (!active) return false
                if (shapeTool >= 0) {
                    aimShape(sx, sy)
                    active = false
                    finishShape()
                    shapeTool = -1
                    invalidate()
                    return true
                }
                if (doorStroke) aimDoor(sx, sy) else aim(sx, sy)
                active = false
                if (hypot(x1 - x0, y1 - y0) >= MIN_LINE_PX) {
                    val seg = doubleArrayOf(x0, y0, x1, y1)
                    val k = if (doorStroke) {
                        // Shut, the door would lie along the hinge's line: on from it, or back over it.
                        val cx = x0 + roundAway(doorShut[0] * doorLen)
                        val cy = y0 + roundAway(doorShut[1] * doorLen)
                        Kept(nextId++, seg, null, arcDots(x0, y0, x1, y1, cx, cy), doubleArrayOf(cx, cy))
                    } else {
                        Kept(nextId++, seg, if (tool == DASHED) dashLayout(x0, y0, x1, y1) else null, null, null)
                    }
                    kept.add(k)
                    pointsCache = null
                    history.add(Action(k.id, listOf(k), emptyList()))
                    send(k)
                }
                invalidate()
            }
            MotionEvent.ACTION_CANCEL -> {
                active = false
                trimming = false
                measuring = false
                dragging = false
                boxing = false
                cut = null
                shapeTool = -1
                invalidate()
            }
        }
        return true
    }

    /** Calls [f] with every line there is to snap to, x0 y0 x1 y1: the page's and this session's. */
    private inline fun eachSeg(f: (Double, Double, Double, Double) -> Unit) {
        var i = 0
        while (i + 3 < pageSegs.size) {
            if (i / 4 !in cutPages) f(pageSegs[i], pageSegs[i + 1], pageSegs[i + 2], pageSegs[i + 3])
            i += 4
        }
        for (k in kept) if (k.circ == null) f(k.seg[0], k.seg[1], k.seg[2], k.seg[3])
    }

    /** Calls [f] with every circle, x y r: the page's and this session's. */
    private inline fun eachCircle(f: (Double, Double, Double) -> Unit) {
        var i = 0
        while (i + 3 < pageCircles.size) {
            if (i / 4 !in cutCircles) f(pageCircles[i], pageCircles[i + 1], pageCircles[i + 2])
            i += 4
        }
        for (k in kept) k.circ?.let { f(it[0], it[1], it[2]) }
    }

    /**
     * Calls [f] with every end there is to snap to: lines' ends, where doors close, and circles'
     * centres and quarter points.
     */
    private inline fun eachEnd(f: (Double, Double) -> Unit) {
        eachSeg { ax, ay, bx, by ->
            f(ax, ay)
            f(bx, by)
        }
        eachCircle { cx, cy, r ->
            val x = Math.round(cx).toDouble()
            val y = Math.round(cy).toDouble()
            f(x, y)
            f(Math.round(cx + r).toDouble(), y)
            f(Math.round(cx - r).toDouble(), y)
            f(x, Math.round(cy + r).toDouble())
            f(x, Math.round(cy - r).toDouble())
        }
        var i = 0
        while (i + 1 < pageEnds.size) {
            f(pageEnds[i], pageEnds[i + 1])
            i += 2
        }
        for (k in kept) {
            val p = k.shut ?: continue
            f(p[0], p[1])
        }
    }

    /**
     * Takes back the last step, a line drawn (and its label), a trim or a Dim: off this view at once, and JS
     * takes it back too ("ToScaleDraftUndo", {id}). None of it is in the note yet. Not mid-stroke.
     */
    private fun undo() {
        if (active || trimming || measuring || dragging || boxing) return
        val a = history.removeLastOrNull() ?: return
        measured = null
        kept.removeAll(a.added)
        kept.addAll(a.removed)
        cutPages.removeAll(a.cutPages.toSet())
        cutCircles.removeAll(a.cutCircles.toSet())
        pointsCache = null
        val gone = a.added.map { it.id }.toSet()
        labels = labels.filter { it.id !in gone }
        val map = Arguments.createMap()
        map.putInt("id", a.id)
        emit(UNDO_EVENT, map)
    }

    /**
     * Measure's end for a pen at (x, y): onto a point to snap to, else onto a line or circle within
     * reach, else where the pen is; no length steps or angle snapping, so it reads what is there.
     * Then what it reads ([measureNow]).
     */
    private fun aimMeasure(rx: Double, ry: Double) {
        val x = rx.coerceIn(0.0, areaRight - 1.0)
        val y = ry.coerceIn(0.0, areaBottom - 1.0)
        val end = snapAt(x, y, doubleArrayOf(x0, y0))
        val on = if (end == null) nearestOnLine(x, y, true) else null
        endSnapped = end != null || on != null
        endMark = end?.get(2)?.toInt() ?: if (on != null) SNAP_ON else -1
        x1 = end?.get(0) ?: on?.get(0) ?: Math.round(x).toDouble()
        y1 = end?.get(1) ?: on?.get(1) ?: Math.round(y).toDouble()
        measureText = measureNow()
    }

    /**
     * The one line within [px] of (x, y), x0 y0 x1 y1; null if none, or if lines running different
     * ways are that near (a corner), so Measure reads no angle from a corner.
     */
    private fun lineAt(x: Double, y: Double, px: Double): DoubleArray? {
        var found: DoubleArray? = null
        var many = false
        eachSeg { ax, ay, bx, by ->
            if (hypot(bx - ax, by - ay) >= 1 && pointSegDistance(x, y, ax, ay, bx, by) <= px) {
                val f = found
                if (f == null) {
                    found = doubleArrayOf(ax, ay, bx, by)
                } else {
                    val cross = (f[2] - f[0]) * (by - ay) - (f[3] - f[1]) * (bx - ax)
                    if (abs(cross) > 1e-6 * hypot(f[2] - f[0], f[3] - f[1]) * hypot(bx - ax, by - ay)) many = true
                }
            }
        }
        return if (many) null else found
    }

    /**
     * What Measure reads from [x0] [y0] to [x1] [y1]: the distance, with its angle when that isn't a
     * multiple of 45°. If it starts on one line and ends on another, the angle between them (and the
     * angle on the other side), or for parallel lines the gap between them, square across.
     */
    private fun measureNow(): String {
        val d = hypot(x1 - x0, y1 - y0)
        // Tidied as a line's label is ([tidyValue]): within read-back error of a whole step, that step.
        val parts = mutableListOf(labelText(tidyValue(x0, y0, x1, y1).first, metric))
        if (d >= MIN_LINE_PX) {
            val deg = Math.toDegrees(atan2(-(y1 - y0), x1 - x0)).let { if (it < 0) it + 360 else it }
            if (abs(deg / 45.0 - Math.round(deg / 45.0)) * 45.0 > 0.5) parts.add("${Math.round(deg) % 360}°")
        }
        val a = if (startSnapped) lineAt(x0, y0, ON_LINE_PX) else null
        val b = if (endSnapped) lineAt(x1, y1, ON_LINE_PX) else null
        if (a != null && b != null && !(a contentEquals b)) {
            val ua = atan2(a[3] - a[1], a[2] - a[0])
            val ub = atan2(b[3] - b[1], b[2] - b[0])
            var between = Math.toDegrees(abs(ua - ub)) % 180.0
            if (between > 90) between = 180 - between
            if (between < PARALLEL_DEG) {
                val len = hypot(b[2] - b[0], b[3] - b[1])
                val gap = abs((x0 - b[0]) * (b[3] - b[1]) - (y0 - b[1]) * (b[2] - b[0])) / len
                parts.add("gap ${labelText(tidyValue(0.0, 0.0, gap, 0.0).first, metric)}")
            } else {
                val r = Math.round(between * 10) / 10.0
                parts.add("∠ ${num(r)}° / ${num(Math.round((180 - between) * 10) / 10.0)}°")
            }
        }
        return parts.joinToString("   ")
    }

    /**
     * A tap with Measure: the length of the line under the pen (with its angle when that isn't a
     * multiple of 45°), or the diameter of the circle; shown along it. Else a hint.
     */
    private fun measureAt(x: Double, y: Double) {
        var bestD = SNAP_PX
        var seg: DoubleArray? = null
        var circ: DoubleArray? = null
        eachSeg { ax, ay, bx, by ->
            val d = pointSegDistance(x, y, ax, ay, bx, by)
            if (d <= bestD) {
                bestD = d
                seg = doubleArrayOf(ax, ay, bx, by)
            }
        }
        eachCircle { cx, cy, r ->
            val d = abs(hypot(x - cx, y - cy) - r)
            if (d <= bestD) {
                bestD = d
                circ = doubleArrayOf(cx, cy, r)
                seg = null
            }
        }
        val l = seg
        val c = circ
        when {
            l != null -> {
                x0 = l[0]; y0 = l[1]; x1 = l[2]; y1 = l[3]
                startSnapped = false
                endSnapped = false
                measureText = measureNow()
            }
            c != null -> {
                x0 = c[0] - c[2]; y0 = c[1]; x1 = c[0] + c[2]; y1 = c[1]
                startSnapped = false
                endSnapped = false
                measureText = "Ø${labelText(toValue(2 * c[2]), metric)}"
            }
            else -> {
                showHint("Drag between two points, or tap a line", x, y)
                return
            }
        }
        measured = doubleArrayOf(x0, y0, x1, y1)
        sendMeasure(if (c != null) "circle" else "line")
    }

    /** Tells JS what Measure read ("ToScaleDraftMeasure"), for the log. */
    private fun sendMeasure(how: String) {
        val m = measured ?: return
        val map = Arguments.createMap()
        map.putString("how", how)
        map.putString("text", measureText)
        map.putDouble("x0", m[0])
        map.putDouble("y0", m[1])
        map.putDouble("x1", m[2])
        map.putDouble("y1", m[3])
        emit(MEASURE_EVENT, map)
    }

    /**
     * A Dim, worked out by JS (flow.ts, dim.ts): one Undo step [id] that takes the kept lines and
     * circles [remove] (their ids) out of the session, and the page's lines [cutPages] and circles
     * [cutCircles] (indices) off this view, and puts [add] in: each with its id, x0 y0 x1 y1 (a
     * circle: cx cy r, its centre as its line), and dashes, arc dots and shut point if it has them;
     * its page line (page, and moved), and its ink width w, else the width of the kept line [from]
     * it replaces. JS has the step already, so nothing is sent back. False, changing nothing, if a
     * line to remove isn't here or the pen is down.
     */
    fun applyEdit(e: ReadableMap): Boolean {
        if (active || trimming) return false
        val ids = e.getArray("remove")?.toArrayList()?.map { (it as Double).toInt() } ?: emptyList()
        val removed = ids.map { id -> kept.firstOrNull { it.id == id } ?: return false }
        val nums = { key: String -> e.getArray(key)?.toArrayList()?.map { (it as Double).toInt() } ?: emptyList() }
        val pages = nums("cutPages").filter { it !in cutPages }
        val circles = nums("cutCircles").filter { it !in cutCircles }
        val added = mutableListOf<Kept>()
        val adds = e.getArray("add")
        for (i in 0 until (adds?.size() ?: 0)) {
            val m = adds!!.getMap(i) ?: continue
            val arr = { key: String -> if (m.hasKey(key) && !m.isNull(key)) m.getArray(key)?.toArrayList()?.map { (it as Double) }?.toDoubleArray() else null }
            val from = if (m.hasKey("from")) m.getInt("from") else -1
            val w = if (m.hasKey("w") && m.getDouble("w") > 0) m.getDouble("w") else removed.firstOrNull { it.id == from }?.w ?: 0.0
            val circ = arr("circ")
            val seg = if (circ != null) doubleArrayOf(circ[0], circ[1], circ[0], circ[1]) else doubleArrayOf(m.getDouble("x0"), m.getDouble("y0"), m.getDouble("x1"), m.getDouble("y1"))
            val page = if (m.hasKey("page")) m.getInt("page") else -1
            added.add(Kept(m.getInt("id"), seg, arr("dashes"), arr("arc"), arr("shut"), page, w, circ, page >= 0))
        }
        kept.removeAll(removed)
        kept.addAll(added)
        cutPages.addAll(pages)
        cutCircles.addAll(circles)
        pointsCache = null
        history.add(Action(e.getInt("id"), added, removed, pages, circles))
        val gone = removed.map { it.id }.toSet()
        labels = labels.filter { it.id !in gone }
        invalidate()
        return true
    }

    /** A hint by the pen (JS's, for Dim: "Tap a label"). */
    fun hintAt(text: String, x: Double, y: Double) = showHint(text, x, y)

    /**
     * The part of a line Trim takes out for a pen at (x, y): of the nearest line within [SNAP_PX]
     * that Trim cuts (not a door's leaf, nor a dashed line of the page), from the last place before
     * the pen to the first after it where another line crosses it or ends on it, or a door shuts on
     * it ([breaksOn]), or its own end. Null if there's no such line.
     */
    private fun trimAt(x: Double, y: Double): Cut? {
        var bestD = SNAP_PX
        var bestK: Kept? = null
        var bestPage = -1
        var i = 0
        while (i + 3 < pageSegs.size) {
            val n = i / 4
            if (n !in cutPages && segTrim.getOrElse(n) { 0 } == 1) {
                val d = pointSegDistance(x, y, pageSegs[i], pageSegs[i + 1], pageSegs[i + 2], pageSegs[i + 3])
                if (d <= bestD) {
                    bestD = d
                    bestPage = n
                    bestK = null
                }
            }
            i += 4
        }
        for (k in kept) {
            if (k.arc != null || k.circ != null) continue
            val d = pointSegDistance(x, y, k.seg[0], k.seg[1], k.seg[2], k.seg[3])
            if (d <= bestD) {
                bestD = d
                bestK = k
                bestPage = k.page
            }
        }
        val k = bestK
        if (k == null && bestPage < 0) return null
        val seg = k?.seg ?: pageSegs.copyOfRange(bestPage * 4, bestPage * 4 + 4)
        val len = hypot(seg[2] - seg[0], seg[3] - seg[1])
        if (len < 1) return null
        val at = (((x - seg[0]) * (seg[2] - seg[0]) + (y - seg[1]) * (seg[3] - seg[1])) / len).coerceIn(0.0, len)
        val breaks = breaksOn(seg, if (k == null) bestPage else -1, k)
        val lo = breaks.lastOrNull { it < at } ?: 0.0
        val hi = breaks.firstOrNull { it > at } ?: len
        val w = when {
            bestPage >= 0 -> segW.getOrElse(bestPage) { 1.0 }
            k?.dashes != null -> DASH_W.toDouble()
            else -> solid.strokeWidth.toDouble()
        }
        return Cut(k, bestPage, seg, len, lo, hi, w)
    }

    /**
     * Where along line [seg] (px from its start, in order) other lines cross it or end on it (within
     * [BREAK_PX]), and doors shut on it, leaving out its own ends ([END_PX]). The line itself is the
     * page's line [skipPage] or the kept line [skipKept].
     */
    private fun breaksOn(seg: DoubleArray, skipPage: Int, skipKept: Kept?): List<Double> {
        val ax = seg[0]
        val ay = seg[1]
        val len = hypot(seg[2] - ax, seg[3] - ay)
        val ux = (seg[2] - ax) / len
        val uy = (seg[3] - ay) / len
        val out = mutableListOf<Double>()
        val point = { px: Double, py: Double ->
            val t = (px - ax) * ux + (py - ay) * uy
            if (abs((px - ax) * uy - (py - ay) * ux) <= BREAK_PX && t > END_PX && t < len - END_PX) out.add(t)
        }
        val line = { cx: Double, cy: Double, dx: Double, dy: Double ->
            point(cx, cy)
            point(dx, dy)
            val sx = dx - cx
            val sy = dy - cy
            val den = ux * sy - uy * sx
            if (abs(den) > 1e-9) {
                val qx = cx - ax
                val qy = cy - ay
                val t = (qx * sy - qy * sx) / den
                val s = (qx * uy - qy * ux) / den
                if (s > 0 && s < 1 && t > END_PX && t < len - END_PX) out.add(t)
            }
        }
        var i = 0
        while (i + 3 < pageSegs.size) {
            val n = i / 4
            if (n != skipPage && n !in cutPages) line(pageSegs[i], pageSegs[i + 1], pageSegs[i + 2], pageSegs[i + 3])
            i += 4
        }
        for (k in kept) if (k !== skipKept && k.circ == null) line(k.seg[0], k.seg[1], k.seg[2], k.seg[3])
        eachCircle { cx, cy, r ->
            // Where the line crosses the circle: either side of the foot of the centre on it.
            val foot = (cx - ax) * ux + (cy - ay) * uy
            val off = abs((cx - ax) * uy - (cy - ay) * ux)
            if (off <= r) {
                val half = Math.sqrt(r * r - off * off)
                for (t in doubleArrayOf(foot - half, foot + half)) if (t > END_PX && t < len - END_PX) out.add(t)
            }
        }
        i = 0
        while (i + 1 < pageEnds.size) {
            point(pageEnds[i], pageEnds[i + 1])
            i += 2
        }
        for (k in kept) k.shut?.let { point(it[0], it[1]) }
        out.sort()
        return out
    }

    /**
     * Takes out what [c] says: the line it cuts goes, and what's left of it either side comes back
     * as new lines, each a whole number of px, with ends where the old one had them. A dashed line's
     * pieces are laid out afresh. The page's lines can't lose their last piece: a plugin can't
     * reliably delete from the note (sticker.ts). Sent to JS ("ToScaleDraftTrim").
     */
    private fun trim(c: Cut) {
        val s = c.seg
        val ux = (s[2] - s[0]) / c.len
        val uy = (s[3] - s[1]) / c.len
        val pieces = mutableListOf<DoubleArray>()
        if (c.lo >= MIN_PIECE_PX) pieces.add(doubleArrayOf(s[0], s[1], Math.round(s[0] + ux * c.lo).toDouble(), Math.round(s[1] + uy * c.lo).toDouble()))
        if (c.len - c.hi >= MIN_PIECE_PX) pieces.add(doubleArrayOf(Math.round(s[0] + ux * c.hi).toDouble(), Math.round(s[1] + uy * c.hi).toDouble(), s[2], s[3]))
        if (pieces.isEmpty() && c.page >= 0 && kept.none { it.page == c.page && it !== c.k }) {
            showHint("Lines on the page can't be trimmed away whole", s[0] + ux * (c.lo + c.hi) / 2, s[1] + uy * (c.lo + c.hi) / 2)
            return
        }
        val id = nextId++
        val dashed = c.k?.dashes != null
        val moved = c.k?.moved ?: false
        val w = c.k?.w ?: 0.0
        val added = pieces.map { p -> Kept(nextId++, p, if (dashed) dashLayout(p[0], p[1], p[2], p[3]) else null, null, null, c.page, w, moved = moved) }
        val removed = listOfNotNull(c.k)
        val cutPage = if (c.k == null) c.page else -1
        kept.removeAll(removed)
        kept.addAll(added)
        if (cutPage >= 0) cutPages.add(cutPage)
        pointsCache = null
        history.add(Action(id, added, removed, if (cutPage >= 0) listOf(cutPage) else emptyList()))
        val gone = removed.map { it.id }.toSet()
        labels = labels.filter { it.id !in gone }
        val map = Arguments.createMap()
        map.putInt("id", id)
        map.putInt("target", c.k?.id ?: -1)
        map.putInt("page", c.page)
        map.putBoolean("dashed", dashed)
        val arr = Arguments.createArray()
        for (k in added) {
            val m = Arguments.createMap()
            m.putInt("id", k.id)
            m.putDouble("x0", k.seg[0])
            m.putDouble("y0", k.seg[1])
            m.putDouble("x1", k.seg[2])
            m.putDouble("y1", k.seg[3])
            m.putDouble("value", tidyValue(k.seg[0], k.seg[1], k.seg[2], k.seg[3]).first)
            k.dashes?.let { d ->
                val da = Arguments.createArray()
                for (v in d) da.pushDouble(v)
                m.putArray("dashes", da)
            }
            arr.pushMap(m)
        }
        map.putArray("pieces", arr)
        val cutArr = Arguments.createArray()
        for (v in doubleArrayOf(s[0] + ux * c.lo, s[1] + uy * c.lo, s[0] + ux * c.hi, s[1] + uy * c.hi)) cutArr.pushDouble(Math.round(v * 10) / 10.0)
        map.putArray("cut", cutArr)
        map.putDouble("ms", (SystemClock.uptimeMillis() - t0).toDouble())
        emit(TRIM_EVENT, map)
    }

    /** A door's hinge: a line's end, and the way on from it of each line ending there. */
    private class Hinge(val x: Double, val y: Double, val ways: List<DoubleArray>)

    /** The line end within [SNAP_PX] of (x, y), nearest first, as a hinge; null if none. */
    private fun hingeAt(x: Double, y: Double): Hinge? {
        var hx = 0.0
        var hy = 0.0
        var bestD = SNAP_PX
        var found = false
        eachSeg { ax, ay, bx, by ->
            val da = hypot(ax - x, ay - y)
            if (da <= bestD) {
                bestD = da
                hx = ax
                hy = ay
                found = true
            }
            val db = hypot(bx - x, by - y)
            if (db <= bestD) {
                bestD = db
                hx = bx
                hy = by
                found = true
            }
        }
        if (!found) return null
        val ways = mutableListOf<DoubleArray>()
        eachSeg { ax, ay, bx, by ->
            val len = hypot(bx - ax, by - ay)
            if (len >= 1) {
                if (hypot(ax - hx, ay - hy) < 0.5) {
                    ways.add(doubleArrayOf((ax - bx) / len, (ay - by) / len))
                } else if (hypot(bx - hx, by - hy) < 0.5) {
                    ways.add(doubleArrayOf((bx - ax) / len, (by - ay) / len))
                }
            }
        }
        return if (ways.isEmpty()) null else Hinge(hx, hy, ways)
    }

    /**
     * Sets a door's free end for a pen at (x, y): 45° or 135° off the way on of one of the hinge's
     * lines (135° is 45° back over the line itself), to whichever side, angle and line is nearest the
     * pen's direction, at the pen's distance along it, snapped to whole length steps. It shuts 45°
     * round, onto the line's way on or back onto the line ([doorShut]). Both the free end and where
     * the door would shut stay inside the drawing area.
     */
    private fun aimDoor(rx: Double, ry: Double) {
        val vx = rx.coerceIn(0.0, areaRight - 1.0) - x0
        val vy = ry.coerceIn(0.0, areaBottom - 1.0) - y0
        val vlen = hypot(vx, vy)
        var best = -2.0
        var dx = 1.0
        var dy = 0.0
        // sin 45° = sin 135° = COS45; cos 135° = -COS45.
        for (w in doorWays) {
            for (c in doubleArrayOf(COS45, -COS45)) {
                for (side in doubleArrayOf(1.0, -1.0)) {
                    val ex = w[0] * c - w[1] * side * COS45
                    val ey = w[0] * side * COS45 + w[1] * c
                    val along = if (vlen > 0) (vx * ex + vy * ey) / vlen else 0.0
                    if (along > best) {
                        best = along
                        dx = ex
                        dy = ey
                        doorShut = if (c > 0) w else doubleArrayOf(-w[0], -w[1])
                    }
                }
            }
        }
        val u = doorShut
        val fits = { len: Double ->
            inside(x0 + roundAway(dx * len), y0 + roundAway(dy * len)) && inside(x0 + roundAway(u[0] * len), y0 + roundAway(u[1] * len))
        }
        endSnapped = false
        endOnLine = false
        alignedTo = null
        angleSnapped = true
        lengthSnapped = false
        var lengthPx = max(0.0, vx * dx + vy * dy)
        value = toValue(lengthPx)
        if (step > 0) {
            var k = Math.round(value / step)
            while (k > 0 && !fits(toPx(k * step))) k--
            if (k > 0) {
                value = k * step
                lengthPx = toPx(value)
                lengthSnapped = true
            }
        }
        while (!lengthSnapped && lengthPx > 0 && !fits(lengthPx)) lengthPx -= 1.0
        doorLen = lengthPx
        x1 = x0 + roundAway(dx * lengthPx)
        y1 = y0 + roundAway(dy * lengthPx)
        if (!lengthSnapped) value = toValue(hypot(x1 - x0, y1 - y0))
    }

    /** Shows [text] by (x, y) for [HINT_MS]. */
    private fun showHint(text: String, x: Double, y: Double) {
        hint = text
        hintX = x.toFloat()
        hintY = y.toFloat()
        removeCallbacks(clearHint)
        postDelayed(clearHint, HINT_MS)
        invalidate()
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
        eachCircle { cx, cy, r ->
            val dc = hypot(x - cx, y - cy)
            if (dc > 0) {
                val px = cx + (x - cx) / dc * r
                val py = cy + (y - cy) / dc * r
                val d = abs(dc - r)
                if (d <= bestD && (!awayFromStart || hypot(px - x0, py - y0) >= MIN_LINE_PX)) {
                    bestD = d
                    best = doubleArrayOf(Math.round(px).toDouble(), Math.round(py).toDouble())
                }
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
        eachCircle { cx, cy, r ->
            val foot = (cx - x0) * ux + (cy - y0) * uy
            val off2 = (cx - x0) * (cx - x0) + (cy - y0) * (cy - y0) - foot * foot
            if (off2 <= r * r) {
                val half = Math.sqrt(r * r - off2)
                for (t in doubleArrayOf(foot - half, foot + half)) {
                    val d = abs(t - reach)
                    if (t >= MIN_LINE_PX && d <= bestD) {
                        bestD = d
                        best = t
                    }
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
        val (v, snapped) = tidyValue(x0, y0, x1, y1)
        lengthSnapped = snapped
        return v
    }

    /** [snappedValue] for any line: its length, and whether it was tidied to whole steps. */
    private fun tidyValue(ax: Double, ay: Double, bx: Double, by: Double): Pair<Double, Boolean> {
        val px = hypot(bx - ax, by - ay)
        val measured = toValue(px)
        if (step <= 0 || px < 1) return Pair(measured, false)
        val rad = atan2(by - ay, bx - ax)
        val near = Math.round(rad / RIGHT_ANGLE) * RIGHT_ANGLE
        if (abs(sin(rad - near)) * px > ALIGNED_PX) return Pair(measured, false)
        val k = Math.round(measured / step)
        if (k <= 0) return Pair(measured, false)
        val tolerance = minOf(READBACK_PX + STRETCH * px, 0.4 * toPx(step))
        if (abs(px - toPx(k * step)) > tolerance) return Pair(measured, false)
        return Pair(k * step, true)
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
        endMark = -1
        val end = snapAt(x, y, doubleArrayOf(x0, y0))
        if (end != null && hypot(end[0] - x0, end[1] - y0) >= MIN_LINE_PX) {
            endSnapped = true
            endMark = end[2].toInt()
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
                endMark = SNAP_ON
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
                endMark = SNAP_ON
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

    /**
     * The start of a line or shape for a pen at (x, y): onto a snap point ([snapAt]), else onto a
     * line or circle within reach, else where the pen is, to the nearest pixel.
     */
    /**
     * Rotate's point to turn about, at the pen: snapped as a line's start is (to ends, circles'
     * centres, midpoints and crossings, else onto a line), [x1] [y1] with it.
     */
    private fun aimPivot(rx: Double, ry: Double) {
        setStart(rx.coerceIn(0.0, areaRight - 1.0), ry.coerceIn(0.0, areaBottom - 1.0))
        x1 = x0
        y1 = y0
    }

    private fun setStart(sx: Double, sy: Double) {
        val snap = snapAt(sx, sy, null)
        val on = if (snap == null) nearestOnLine(sx, sy, false) else null
        startSnapped = snap != null || on != null
        startOnLine = on != null
        startMark = snap?.get(2)?.toInt() ?: if (on != null) SNAP_ON else -1
        x0 = snap?.get(0) ?: on?.get(0) ?: Math.round(sx).toDouble()
        y0 = snap?.get(1) ?: on?.get(1) ?: Math.round(sy).toDouble()
        endMark = -1
    }

    /**
     * The point within [SNAP_PX] of (x, y) to snap to, x y kind, or null: an end first ([eachEnd]),
     * else the nearest midpoint or crossing ([snapPoints]), each to the nearest pixel. [not] is left
     * out (the line's own start).
     */
    private fun snapAt(x: Double, y: Double, not: DoubleArray?): DoubleArray? {
        nearestEnd(x, y, not)?.let { return doubleArrayOf(it[0], it[1], SNAP_END.toDouble()) }
        var best: DoubleArray? = null
        var bestD = SNAP_PX
        val p = snapPoints()
        var i = 0
        while (i + 2 < p.size) {
            val px = Math.round(p[i]).toDouble()
            val py = Math.round(p[i + 1]).toDouble()
            if (not == null || px != not[0] || py != not[1]) {
                val d = hypot(p[i] - x, p[i + 1] - y)
                if (d <= bestD) {
                    bestD = d
                    best = doubleArrayOf(px, py, p[i + 2])
                }
            }
            i += 3
        }
        return best
    }

    /** Lines' midpoints and where lines and circles cross, x y kind in turn: [pointsCache]. */
    private fun snapPoints(): DoubleArray {
        pointsCache?.let { return it }
        val segs = mutableListOf<DoubleArray>()
        eachSeg { ax, ay, bx, by -> segs.add(doubleArrayOf(ax, ay, bx, by)) }
        val circles = mutableListOf<DoubleArray>()
        eachCircle { cx, cy, r -> circles.add(doubleArrayOf(cx, cy, r)) }
        val out = ArrayList<Double>()
        val add = { x: Double, y: Double, kind: Int ->
            out.add(x)
            out.add(y)
            out.add(kind.toDouble())
        }
        for (a in segs) add((a[0] + a[2]) / 2, (a[1] + a[3]) / 2, SNAP_MID)
        for (i in segs.indices) {
            val a = segs[i]
            val ux = a[2] - a[0]
            val uy = a[3] - a[1]
            for (j in i + 1 until segs.size) {
                val b = segs[j]
                val vx = b[2] - b[0]
                val vy = b[3] - b[1]
                val den = ux * vy - uy * vx
                if (abs(den) < 1e-9) continue
                val qx = b[0] - a[0]
                val qy = b[1] - a[1]
                val t = (qx * vy - qy * vx) / den
                val u = (qx * uy - qy * ux) / den
                if (t in 0.0..1.0 && u in 0.0..1.0) add(a[0] + t * ux, a[1] + t * uy, SNAP_CROSS)
            }
            val len = hypot(ux, uy)
            if (len < 1) continue
            for (c in circles) {
                val foot = ((c[0] - a[0]) * ux + (c[1] - a[1]) * uy) / len
                val off = abs((c[0] - a[0]) * uy - (c[1] - a[1]) * ux) / len
                if (off > c[2]) continue
                val half = Math.sqrt(c[2] * c[2] - off * off)
                for (t in doubleArrayOf(foot - half, foot + half)) {
                    if (t >= 0 && t <= len) add(a[0] + ux / len * t, a[1] + uy / len * t, SNAP_CROSS)
                }
            }
        }
        val arr = out.toDoubleArray()
        pointsCache = arr
        return arr
    }

    /** Starts a rectangle, polygon or circle at the pen: its corner or centre snaps like a line's start. */
    private fun startShape(sx: Double, sy: Double) {
        doorStroke = false
        shapeTool = tool
        active = true
        moves = 0
        t0 = SystemClock.uptimeMillis()
        setStart(sx, sy)
        aimShape(sx, sy)
        invalidate()
    }

    private fun aimShape(rx: Double, ry: Double) {
        penX = rx
        penY = ry
        when (shapeTool) {
            RECT -> aimRect(rx, ry)
            POLYGON -> aimPolygon(rx, ry)
            CIRCLE -> aimCircle(rx, ry)
            OFFSET -> aimOffset(rx, ry)
        }
    }

    /**
     * A signed run [d] px from [from] along x or y, a whole number of length steps (rounded away
     * from the start, as lines are), with its end inside the drawing area; as the pen has it, to
     * the pixel, if steps are off or none fits.
     */
    private fun stepped(from: Double, d: Double, alongX: Boolean): Double {
        val limit = if (alongX) areaRight - 1.0 else areaBottom - 1.0
        val fits = { v: Double -> from + v in 0.0..limit }
        if (step > 0 && abs(d) >= 1) {
            var k = Math.round(toValue(abs(d)) / step)
            while (k > 0 && !fits(Math.signum(d) * roundAway(toPx(k * step)))) k--
            if (k > 0) return Math.signum(d) * roundAway(toPx(k * step))
        }
        return roundAway(d)
    }

    /**
     * A rectangle's far corner for the pen: onto a point to snap to ([snapAt]) if that leaves both
     * sides at least [MIN_LINE_PX], else each side a whole number of length steps ([stepped]).
     */
    private fun aimRect(rx: Double, ry: Double) {
        val x = rx.coerceIn(0.0, areaRight - 1.0)
        val y = ry.coerceIn(0.0, areaBottom - 1.0)
        val p = snapAt(x, y, doubleArrayOf(x0, y0))
        if (p != null && abs(p[0] - x0) >= MIN_LINE_PX && abs(p[1] - y0) >= MIN_LINE_PX) {
            x1 = p[0]
            y1 = p[1]
            endMark = p[2].toInt()
            markX = p[0]
            markY = p[1]
        } else {
            endMark = -1
            x1 = x0 + stepped(x0, x - x0, true)
            y1 = y0 + stepped(y0, y - y0, false)
        }
        rectW = tidyValue(x0, y0, x1, y0).first
        rectH = tidyValue(x0, y0, x0, y1).first
    }

    /** The corners of a [sides]-sided polygon centred on the start, [side] px a side, its first corner [a] round. */
    private fun polygonAt(side: Double, a: Double): DoubleArray {
        val r = side / (2 * sin(Math.PI / sides))
        return DoubleArray(sides * 2) { i ->
            val t = a + 2 * Math.PI * (i / 2) / sides
            if (i % 2 == 0) Math.round(x0 + r * cos(t)).toDouble() else Math.round(y0 + r * sin(t)).toDouble()
        }
    }

    private fun allInside(v: DoubleArray): Boolean {
        var i = 0
        while (i + 1 < v.size) {
            if (!inside(v[i], v[i + 1])) return false
            i += 2
        }
        return true
    }

    /**
     * A regular polygon for the pen: centred on the start with a corner toward the pen (snapped to
     * 15° steps when within [snapDeg]), its side a whole number of length steps, every corner
     * inside the drawing area.
     */
    private fun aimPolygon(rx: Double, ry: Double) {
        val dx = rx.coerceIn(0.0, areaRight - 1.0) - x0
        val dy = ry.coerceIn(0.0, areaBottom - 1.0) - y0
        val len = hypot(dx, dy)
        if (len < 1) {
            verts = DoubleArray(0)
            polyValue = 0.0
            return
        }
        var a = atan2(dy, dx)
        val deg = Math.toDegrees(a)
        val near = Math.round(deg / 15.0) * 15.0
        if (abs(deg - near) <= snapDeg) a = Math.toRadians(near)
        var side = 2 * len * sin(Math.PI / sides)
        var v: DoubleArray? = null
        if (step > 0) {
            var k = Math.round(toValue(side) / step)
            while (k > 0 && !allInside(polygonAt(toPx(k * step), a))) k--
            if (k > 0) {
                polyValue = k * step
                v = polygonAt(toPx(polyValue), a)
            }
        }
        if (v == null) {
            while (side > 1 && !allInside(polygonAt(side, a))) side -= 1.0
            polyValue = toValue(side)
            v = polygonAt(side, a)
        }
        verts = v
    }

    private fun circleInside(r: Double) = inside(x0 - r, y0 - r) && inside(x0 + r, y0 + r)

    /**
     * A circle for the pen, centred on the start: through a point to snap to ([snapAt]), else its
     * diameter a whole number of length steps, inside the drawing area. The radius is whole pixels,
     * as the note keeps it (205.75 read back as 205).
     */
    private fun aimCircle(rx: Double, ry: Double) {
        val x = rx.coerceIn(0.0, areaRight - 1.0)
        val y = ry.coerceIn(0.0, areaBottom - 1.0)
        val p = snapAt(x, y, doubleArrayOf(x0, y0))
        if (p != null && hypot(p[0] - x0, p[1] - y0) >= MIN_LINE_PX / 2 && circleInside(hypot(p[0] - x0, p[1] - y0))) {
            radius = Math.round(hypot(p[0] - x0, p[1] - y0)).toDouble()
            endMark = p[2].toInt()
            markX = p[0]
            markY = p[1]
        } else {
            endMark = -1
            var r = hypot(x - x0, y - y0)
            if (step > 0 && r >= 1) {
                var k = Math.round(toValue(2 * r) / step)
                while (k > 0 && !circleInside(toPx(k * step) / 2)) k--
                if (k > 0) r = toPx(k * step) / 2
            }
            r = Math.round(r).toDouble()
            while (r > 1 && !circleInside(r)) r -= 1.0
            radius = r
        }
        circValue = tidyValue(x0 - radius, y0, x0 + radius, y0).first
    }

    /**
     * What Offset copies for a press at (x, y): the nearest line or circle within [SNAP_PX]. Not a
     * door's leaf; a dashed line is copied dashed. Null if there's none.
     */
    private fun offsetSource(x: Double, y: Double): Source? {
        var best: Source? = null
        var bestD = SNAP_PX
        var i = 0
        while (i + 3 < pageSegs.size) {
            val n = i / 4
            val trims = segTrim.getOrElse(n) { 0 } == 1
            val dashed = segW.getOrElse(n) { 0.0 } <= 0
            if (n !in cutPages && (trims || dashed)) {
                val d = pointSegDistance(x, y, pageSegs[i], pageSegs[i + 1], pageSegs[i + 2], pageSegs[i + 3])
                if (d <= bestD) {
                    bestD = d
                    best = Source(null, n, -1, pageSegs.copyOfRange(i, i + 4), null, dashed, if (dashed) 0.0 else segW[n])
                }
            }
            i += 4
        }
        i = 0
        while (i + 3 < pageCircles.size) {
            val d = if (i / 4 in cutCircles) Double.MAX_VALUE else abs(hypot(x - pageCircles[i], y - pageCircles[i + 1]) - pageCircles[i + 2])
            if (d <= bestD) {
                bestD = d
                best = Source(null, -1, i / 4, null, pageCircles.copyOfRange(i, i + 3), false, pageCircles[i + 3])
            }
            i += 4
        }
        for (k in kept) {
            if (k.arc != null) continue
            val c = k.circ
            val d = if (c != null) abs(hypot(x - c[0], y - c[1]) - c[2]) else pointSegDistance(x, y, k.seg[0], k.seg[1], k.seg[2], k.seg[3])
            if (d <= bestD) {
                bestD = d
                val w = if (k.page >= 0 && !k.moved) segW.getOrElse(k.page) { 0.0 } else k.w
                best = Source(k, k.page, -1, if (c == null) k.seg else null, c, k.dashes != null, w)
            }
        }
        return best
    }

    /**
     * The offset copy for the pen: a line moved square off its source (the same length and angle,
     * moved by whole pixels) by the pen's distance from it, a whole number of length steps, or
     * through a point to snap to; or a circle with the same centre, its radius changed the same way.
     * The copy stays inside the drawing area.
     */
    private fun aimOffset(rx: Double, ry: Double) {
        val src = offSrc ?: return
        val x = rx.coerceIn(0.0, areaRight - 1.0)
        val y = ry.coerceIn(0.0, areaBottom - 1.0)
        val p = snapAt(x, y, null)
        endMark = -1
        val seg = src.seg
        val circ = src.circ
        if (seg != null) {
            val len = hypot(seg[2] - seg[0], seg[3] - seg[1])
            val nx = -(seg[3] - seg[1]) / len
            val ny = (seg[2] - seg[0]) / len
            val along = { px: Double, py: Double -> (px - seg[0]) * nx + (py - seg[1]) * ny }
            val copy = { d: Double ->
                val mx = roundAway(d * nx)
                val my = roundAway(d * ny)
                doubleArrayOf(seg[0] + mx, seg[1] + my, seg[2] + mx, seg[3] + my)
            }
            val fits = { c: DoubleArray -> inside(c[0], c[1]) && inside(c[2], c[3]) }
            var d = along(x, y)
            var snapped = false
            if (p != null && abs(along(p[0], p[1])) >= 1 && fits(copy(along(p[0], p[1])))) {
                d = along(p[0], p[1])
                endMark = p[2].toInt()
                markX = p[0]
                markY = p[1]
                snapped = true
            } else if (step > 0 && abs(d) >= 1) {
                var k = Math.round(toValue(abs(d)) / step)
                while (k > 0 && !fits(copy(Math.signum(d) * toPx(k * step)))) k--
                if (k > 0) {
                    d = Math.signum(d) * toPx(k * step)
                    snapped = true
                }
            }
            if (!snapped) while (abs(d) > 1 && !fits(copy(d))) d -= Math.signum(d)
            val c = copy(d)
            offSeg = c
            offCirc = null
            // How far off it ends up, square to the line, as a length.
            offValue = if (snapped && endMark < 0) toValue(abs(d)) else toValue(abs(along(c[0], c[1])))
        } else if (circ != null) {
            var r = hypot(x - circ[0], y - circ[1])
            if (p != null && hypot(p[0] - circ[0], p[1] - circ[1]) >= 1) {
                r = hypot(p[0] - circ[0], p[1] - circ[1])
                endMark = p[2].toInt()
                markX = p[0]
                markY = p[1]
            } else if (step > 0) {
                val dr = r - circ[2]
                val k = Math.round(toValue(abs(dr)) / step)
                r = circ[2] + Math.signum(dr) * toPx(k * step)
            }
            r = max(1.0, Math.round(r).toDouble())
            while (r > 1 && !(inside(circ[0] - r, circ[1] - r) && inside(circ[0] + r, circ[1] + r))) r -= 1.0
            offCirc = doubleArrayOf(circ[0], circ[1], r)
            offSeg = null
            offValue = toValue(abs(r - circ[2]))
        }
    }

    /**
     * Keeps the shape or offset drawn, as one step for Undo, and sends it to JS ("ToScaleDraftShape"):
     * a rectangle's four sides and a polygon's, each a line; a circle; an offset's copy.
     */
    private fun finishShape() {
        val lines = mutableListOf<Kept>()
        val labelled = mutableSetOf<Kept>()
        val values = HashMap<Kept, Double>()
        val circles = mutableListOf<Kept>()
        val src = offSrc
        when (shapeTool) {
            RECT -> {
                if (abs(x1 - x0) < MIN_LINE_PX || abs(y1 - y0) < MIN_LINE_PX) return
                val c = doubleArrayOf(x0, y0, x1, y0, x1, y1, x0, y1)
                for (i in 0 until 4) {
                    val j = (i + 1) % 4
                    lines.add(Kept(nextId++, doubleArrayOf(c[i * 2], c[i * 2 + 1], c[j * 2], c[j * 2 + 1]), null, null, null))
                }
                // The top side and the left side are labelled: both labels sit outside.
                val top = if (y0 <= y1) 0 else 2
                val left = if (x0 <= x1) 3 else 1
                labelled.add(lines[top])
                labelled.add(lines[left])
                values[lines[0]] = rectW
                values[lines[2]] = rectW
                values[lines[1]] = rectH
                values[lines[3]] = rectH
            }
            POLYGON -> {
                if (verts.size < 6 || polyValue <= 0) return
                val n = verts.size / 2
                for (i in 0 until n) {
                    val j = (i + 1) % n
                    val k = Kept(nextId++, doubleArrayOf(verts[i * 2], verts[i * 2 + 1], verts[j * 2], verts[j * 2 + 1]), null, null, null)
                    lines.add(k)
                    values[k] = polyValue
                }
                // One side is labelled, the lowest: every side is that long.
                labelled.add(lines.maxByOrNull { it.seg[1] + it.seg[3] } ?: lines[0])
            }
            CIRCLE -> {
                if (radius < MIN_LINE_PX / 2) return
                circles.add(Kept(nextId++, doubleArrayOf(x0, y0, x0, y0), null, null, null, circ = doubleArrayOf(x0, y0, radius)))
            }
            OFFSET -> {
                if (src == null) return
                val seg = offSeg
                val circ = offCirc
                if (seg != null) {
                    if (hypot(seg[0] - src.seg!![0], seg[1] - src.seg[1]) < 1) return
                    val k = Kept(nextId++, seg, if (src.dashed) dashLayout(seg[0], seg[1], seg[2], seg[3]) else null, null, null, w = src.w)
                    lines.add(k)
                    labelled.add(k)
                    values[k] = tidyValue(seg[0], seg[1], seg[2], seg[3]).first
                } else if (circ != null) {
                    if (abs(circ[2] - src.circ!![2]) < 1) return
                    circles.add(Kept(nextId++, doubleArrayOf(circ[0], circ[1], circ[0], circ[1]), null, null, null, w = src.w, circ = circ))
                }
            }
        }
        val added = lines + circles
        if (added.isEmpty()) return
        val id = nextId++
        kept.addAll(added)
        pointsCache = null
        history.add(Action(id, added, emptyList()))
        val map = Arguments.createMap()
        map.putInt("id", id)
        map.putString("kind", TOOL_NAMES[shapeTool])
        val arr = Arguments.createArray()
        for (k in lines) {
            val m = Arguments.createMap()
            m.putInt("id", k.id)
            m.putDouble("x0", k.seg[0])
            m.putDouble("y0", k.seg[1])
            m.putDouble("x1", k.seg[2])
            m.putDouble("y1", k.seg[3])
            m.putDouble("value", values[k] ?: tidyValue(k.seg[0], k.seg[1], k.seg[2], k.seg[3]).first)
            m.putBoolean("label", k in labelled)
            k.dashes?.let { d ->
                val da = Arguments.createArray()
                for (v in d) da.pushDouble(v)
                m.putArray("dashes", da)
            }
            arr.pushMap(m)
        }
        map.putArray("lines", arr)
        val carr = Arguments.createArray()
        for (k in circles) {
            val c = k.circ!!
            val m = Arguments.createMap()
            m.putInt("id", k.id)
            m.putDouble("cx", c[0])
            m.putDouble("cy", c[1])
            m.putDouble("r", c[2])
            m.putDouble("value", if (shapeTool == CIRCLE) circValue else tidyValue(c[0] - c[2], c[1], c[0] + c[2], c[1]).first)
            carr.pushMap(m)
        }
        map.putArray("circles", carr)
        map.putInt("target", src?.k?.id ?: -1)
        map.putInt("page", if (shapeTool == OFFSET && src != null) src.page else -1)
        map.putInt("pageCircle", if (shapeTool == OFFSET && src != null) src.circle else -1)
        map.putDouble("offset", if (shapeTool == OFFSET) offValue else 0.0)
        map.putInt("moves", moves)
        map.putDouble("ms", (SystemClock.uptimeMillis() - t0).toDouble())
        emit(SHAPE_EVENT, map)
    }

    /** A snap point's mark at (x, y): a ring at an end or on a line, a triangle at a midpoint, a ring with a cross where lines cross. */
    private fun drawMark(canvas: Canvas, mark: Int, x: Float, y: Float) {
        when (mark) {
            SNAP_MID -> {
                val r = RING_R
                val path = Path()
                path.moveTo(x, y - r)
                path.lineTo(x + r * 0.87f, y + r / 2)
                path.lineTo(x - r * 0.87f, y + r / 2)
                path.close()
                canvas.drawPath(path, ring)
            }
            SNAP_CROSS -> {
                canvas.drawCircle(x, y, RING_R, ring)
                val d = RING_R * 0.7f
                canvas.drawLine(x - d, y - d, x + d, y + d, ring)
                canvas.drawLine(x - d, y + d, x + d, y - d, ring)
            }
            SNAP_END, SNAP_ON -> canvas.drawCircle(x, y, RING_R, ring)
        }
    }

    /** Draws a live label by (x, y), on white, kept left of the toolbar ([areaRight]). */
    private fun drawLive(canvas: Canvas, label: String, x: Float, y: Float) {
        val w = text.measureText(label)
        val tx = (x + 28f).coerceAtMost(minOf(width, areaRight - at[0]) - w - 12f).coerceAtLeast(8f)
        val ty = (y - 28f).coerceAtLeast(48f)
        canvas.drawRect(tx - 6f, ty - 34f, tx + w + 6f, ty + 10f, textBack)
        canvas.drawText(label, tx, ty, text)
    }

    /** The shape or offset being drawn: dashed, with its snap marks and its size by the pen. */
    private fun drawShape(canvas: Canvas, ox: Float, oy: Float) {
        val ax = x0.toFloat() - ox
        val ay = y0.toFloat() - oy
        val px = penX.toFloat() - ox
        val py = penY.toFloat() - oy
        when (shapeTool) {
            RECT -> {
                val bx = x1.toFloat() - ox
                val by = y1.toFloat() - oy
                canvas.drawRect(minOf(ax, bx), minOf(ay, by), maxOf(ax, bx), maxOf(ay, by), dash)
                drawMark(canvas, startMark, ax, ay)
                drawMark(canvas, endMark, bx, by)
                drawLive(canvas, "${labelText(rectW, metric)} × ${labelText(rectH, metric)}", bx, by)
            }
            POLYGON -> {
                if (verts.size >= 6) {
                    val path = Path()
                    path.moveTo(verts[0].toFloat() - ox, verts[1].toFloat() - oy)
                    var i = 2
                    while (i + 1 < verts.size) {
                        path.lineTo(verts[i].toFloat() - ox, verts[i + 1].toFloat() - oy)
                        i += 2
                    }
                    path.close()
                    canvas.drawPath(path, dash)
                }
                drawMark(canvas, if (startMark >= 0) startMark else SNAP_ON, ax, ay)
                drawLive(canvas, "$sides × ${labelText(polyValue, metric)}", px, py)
            }
            CIRCLE -> {
                canvas.drawCircle(ax, ay, radius.toFloat(), dash)
                drawMark(canvas, if (startMark >= 0) startMark else SNAP_ON, ax, ay)
                if (endMark >= 0) drawMark(canvas, endMark, markX.toFloat() - ox, markY.toFloat() - oy)
                drawLive(canvas, "Ø${labelText(circValue, metric)}", px, py)
            }
            OFFSET -> {
                val seg = offSeg
                val circ = offCirc
                if (seg != null) {
                    canvas.drawLine(seg[0].toFloat() - ox, seg[1].toFloat() - oy, seg[2].toFloat() - ox, seg[3].toFloat() - oy, dash)
                } else if (circ != null) {
                    canvas.drawCircle(circ[0].toFloat() - ox, circ[1].toFloat() - oy, circ[2].toFloat(), dash)
                }
                if (endMark >= 0) drawMark(canvas, endMark, markX.toFloat() - ox, markY.toFloat() - oy)
                drawLive(canvas, "offset ${labelText(offValue, metric)}", px, py)
            }
        }
    }

    /** Distance from (x, y) to the segment from (ax, ay) to (bx, by). */
    private fun pointSegDistance(x: Double, y: Double, ax: Double, ay: Double, bx: Double, by: Double): Double {
        val dx = bx - ax
        val dy = by - ay
        val len2 = dx * dx + dy * dy
        val t = if (len2 > 0) (((x - ax) * dx + (y - ay) * dy) / len2).coerceIn(0.0, 1.0) else 0.0
        return hypot(ax + t * dx - x, ay + t * dy - y)
    }

    /**
     * Paints over line [s] ([len] px long, [w] px of ink) from [lo] to [hi] px along it. An end that
     * is the line's own end is painted past, over its round cap. An end inside it stops [w]/2 short,
     * where the piece left there will end once Done writes it with its round cap, and so clear of
     * the line crossing there.
     */
    private fun blankAlong(canvas: Canvas, s: DoubleArray, len: Double, lo: Double, hi: Double, w: Double, ox: Float, oy: Float, clip: Path? = null) {
        val a = if (lo <= 0.0) -w / 2 - BLANK_PAD_PX else lo + w / 2
        val b = if (hi >= len) len + w / 2 + BLANK_PAD_PX else hi - w / 2
        if (b <= a) return
        val ux = (s[2] - s[0]) / len
        val uy = (s[3] - s[1]) / len
        val half = w / 2 + BLANK_PAD_PX
        blank.strokeWidth = (2 * half).toFloat()
        val ax = (s[0] + ux * a).toFloat() - ox
        val ay = (s[1] + uy * a).toFloat() - oy
        val bx = (s[0] + ux * b).toFloat() - ox
        val by = (s[1] + uy * b).toFloat() - oy
        canvas.drawLine(ax, ay, bx, by, blank)
        if (clip != null) {
            val nx = (-uy * half).toFloat()
            val ny = (ux * half).toFloat()
            clip.moveTo(ax + nx, ay + ny)
            clip.lineTo(bx + nx, by + ny)
            clip.lineTo(bx - nx, by - ny)
            clip.lineTo(ax - nx, ay - ny)
            clip.close()
        }
    }

    /** Where a label's text goes, drawn ([labels]) or painted over ([masks]): its left end and baseline, in screen px. */
    private fun labelAt(lb: Label): FloatArray {
        val w = labelInk.measureText(lb.text)
        val x = when (lb.align) {
            0 -> lb.l + LABEL_PAD_PX
            2 -> lb.r - LABEL_PAD_PX - w
            else -> (lb.l + lb.r - w) / 2 + LABEL_CENTRE_SHIFT_PX
        }
        val fm = labelInk.fontMetrics
        return floatArrayOf(x, (lb.t + lb.b) / 2 - (fm.ascent + fm.descent) / 2 + LABEL_DROP_PX)
    }

    private val textBox = Rect()

    /**
     * Paints over what Trim took out of the page's lines: for each line it cut, the stretches no
     * piece of it covers ([blankAlong]); and the text of the old labels JS names ([masks]). Then
     * draws the page's lines again (pieces of cut ones too) where they cross what was painted over,
     * as the note will still show them: a label may sit over another line. Other ink there (text,
     * pen strokes, dashes) stays painted over until Done.
     */
    private fun drawCuts(canvas: Canvas, ox: Float, oy: Float) {
        if (cutPages.isEmpty() && cutCircles.isEmpty() && masks.isEmpty()) return
        val clip = Path()
        // Rings round circles Dim changed: joined into the clip last, as a union, since a ring has a hole.
        val rings = mutableListOf<Path>()
        for (n in cutCircles) {
            // A circle Dim changed: painted over all round, as wide as its ink and the soft edge.
            if (n * 4 + 3 >= pageCircles.size) continue
            val cx = pageCircles[n * 4].toFloat() - ox
            val cy = pageCircles[n * 4 + 1].toFloat() - oy
            val r = pageCircles[n * 4 + 2].toFloat()
            val half = (pageCircles[n * 4 + 3] / 2 + BLANK_PAD_PX).toFloat()
            blank.strokeWidth = 2 * half
            canvas.drawCircle(cx, cy, r, blank)
            rings.add(Path().apply {
                addCircle(cx, cy, r + half, Path.Direction.CW)
                addCircle(cx, cy, maxOf(0f, r - half), Path.Direction.CCW)
            })
        }
        for (n in cutPages) {
            val s = pageSegs.copyOfRange(n * 4, n * 4 + 4)
            val len = hypot(s[2] - s[0], s[3] - s[1])
            if (len < 1) continue
            val ux = (s[2] - s[0]) / len
            val uy = (s[3] - s[1]) / len
            val along = { x: Double, y: Double -> ((x - s[0]) * ux + (y - s[1]) * uy).coerceIn(0.0, len) }
            val left = kept.filter { it.page == n && !it.moved }.map {
                val p = along(it.seg[0], it.seg[1])
                val q = along(it.seg[2], it.seg[3])
                doubleArrayOf(minOf(p, q), maxOf(p, q))
            }.sortedBy { it[0] }
            val w = segW.getOrElse(n) { 1.0 }
            var at = 0.0
            for (piece in left) {
                if (piece[0] > at) blankAlong(canvas, s, len, at, piece[0], w, ox, oy, clip)
                at = maxOf(at, piece[1])
            }
            if (at < len) blankAlong(canvas, s, len, at, len, w, ox, oy, clip)
        }
        for (lb in masks) {
            val at = labelAt(lb)
            labelInk.getTextBounds(lb.text, 0, lb.text.length, textBox)
            val l = at[0] + textBox.left - MASK_PAD_PX - ox
            val t = at[1] + textBox.top - MASK_PAD_PX - oy
            val r = at[0] + textBox.right + MASK_PAD_PX - ox
            val b = at[1] + textBox.bottom + MASK_PAD_PX - oy
            canvas.drawRect(l, t, r, b, blankFill)
            clip.addRect(l, t, r, b, Path.Direction.CW)
        }
        for (ring in rings) clip.op(ring, Path.Op.UNION)
        canvas.save()
        canvas.clipPath(clip)
        val line = { s: DoubleArray, w: Double ->
            pageInk.strokeWidth = w.toFloat()
            canvas.drawLine(s[0].toFloat() - ox, s[1].toFloat() - oy, s[2].toFloat() - ox, s[3].toFloat() - oy, pageInk)
        }
        var i = 0
        while (i + 3 < pageSegs.size) {
            val n = i / 4
            val w = segW.getOrElse(n) { 0.0 }
            if (n !in cutPages && w > 0) line(pageSegs.copyOfRange(i, i + 4), w)
            i += 4
        }
        for (k in kept) if (k.page >= 0 && !k.moved) line(k.seg, segW.getOrElse(k.page) { 1.0 })
        // The page's circles too: a cut line's end can be painted over just past where it meets one.
        i = 0
        while (i + 3 < pageCircles.size) {
            if (i / 4 in cutCircles) {
                i += 4
                continue
            }
            pageInk.strokeWidth = pageCircles[i + 3].toFloat()
            canvas.drawCircle(pageCircles[i].toFloat() - ox, pageCircles[i + 1].toFloat() - oy, pageCircles[i + 2].toFloat(), pageInk)
            i += 4
        }
        canvas.restore()
    }

    /** The tool whose box holds (x, y) in screen px, or -1. */
    private fun toolAt(x: Double, y: Double): Int {
        var i = 0
        while (i * 4 + 3 < toolRects.size && i < TOOL_NAMES.size) {
            if (x >= toolRects[i * 4] && y >= toolRects[i * 4 + 1] && x < toolRects[i * 4 + 2] && y < toolRects[i * 4 + 3]) return i
            i++
        }
        return -1
    }

    /** Draws dashes or dots, x0 y0 x1 y1 in turn, as the note will. */
    private fun drawSegs(canvas: Canvas, d: DoubleArray, ox: Float, oy: Float) {
        var j = 0
        while (j + 3 < d.size) {
            canvas.drawLine(d[j].toFloat() - ox, d[j + 1].toFloat() - oy, d[j + 2].toFloat() - ox, d[j + 3].toFloat() - oy, dashInk)
            j += 4
        }
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val ox = at[0].toFloat()
        val oy = at[1].toFloat()
        if (tool * 4 + 3 < toolRects.size) {
            val h = FRAME_W / 2
            val r = toolRects
            val k = tool * 4
            canvas.drawRoundRect(r[k] - ox + h, r[k + 1] - oy + h, r[k + 2] - ox - h, r[k + 3] - oy - h, FRAME_R, FRAME_R, frame)
        }
        drawCuts(canvas, ox, oy)
        for (k in kept) {
            if (k.page >= 0 && !k.moved) continue
            val l = k.seg
            val d = k.dashes
            val paint = when {
                k.arc != null -> leaf
                k.w > 0 -> own.apply { strokeWidth = k.w.toFloat() }
                else -> solid
            }
            val c = k.circ
            if (c != null) {
                canvas.drawCircle(c[0].toFloat() - ox, c[1].toFloat() - oy, c[2].toFloat(), paint)
            } else if (d == null) {
                canvas.drawLine(l[0].toFloat() - ox, l[1].toFloat() - oy, l[2].toFloat() - ox, l[3].toFloat() - oy, paint)
            } else {
                drawSegs(canvas, d, ox, oy)
            }
            k.arc?.let { drawSegs(canvas, it, ox, oy) }
        }
        for (lb in labels) {
            val at = labelAt(lb)
            canvas.drawText(lb.text, at[0] - ox, at[1] - oy, labelInk)
            lb.leader?.let { drawSegs(canvas, it, ox, oy) }
        }
        if (history.isEmpty() && undoRect.size == 4) {
            canvas.drawRect(undoRect[0] - ox, undoRect[1] - oy, undoRect[2] - ox, undoRect[3] - oy, dim)
        }
        hint?.let {
            val w = text.measureText(it)
            val tx = (hintX - ox + 24f).coerceAtMost(areaRight - ox - w - 12f).coerceAtLeast(8f)
            val ty = (hintY - oy - 24f).coerceAtLeast(48f)
            canvas.drawRect(tx - 6f, ty - 34f, tx + w + 6f, ty + 10f, textBack)
            canvas.drawText(it, tx, ty, text)
        }
        cut?.let { c ->
            // What Trim would take out: painted over, then dotted.
            blankAlong(canvas, c.seg, c.len, c.lo, c.hi, max(c.w, DASH_W.toDouble()), ox, oy)
            val ux = (c.seg[2] - c.seg[0]) / c.len
            val uy = (c.seg[3] - c.seg[1]) / c.len
            canvas.drawLine(
                (c.seg[0] + ux * c.lo).toFloat() - ox, (c.seg[1] + uy * c.lo).toFloat() - oy,
                (c.seg[0] + ux * c.hi).toFloat() - ox, (c.seg[1] + uy * c.hi).toFloat() - oy, guide,
            )
        }
        val m = if (measuring) doubleArrayOf(x0, y0, x1, y1) else measured
        if (m != null) {
            val ax = m[0].toFloat() - ox
            val ay = m[1].toFloat() - oy
            val bx = m[2].toFloat() - ox
            val by = m[3].toFloat() - oy
            canvas.drawLine(ax, ay, bx, by, guide)
            if (measuring && startSnapped) drawMark(canvas, if (startMark >= 0) startMark else SNAP_END, ax, ay)
            if (measuring && endSnapped) drawMark(canvas, if (endMark >= 0) endMark else SNAP_END, bx, by)
            drawLive(canvas, measureText, bx, by)
        }
        // Select's selection, or the two lines Corner's keypad is open for.
        if (tool == SELECT || tool == CORNER) drawSelection(canvas, ox, oy)
        if (!active) return
        if (shapeTool >= 0) {
            drawShape(canvas, ox, oy)
            return
        }
        val ax = x0.toFloat() - ox
        val ay = y0.toFloat() - oy
        val bx = x1.toFloat() - ox
        val by = y1.toFloat() - oy
        canvas.drawLine(ax, ay, bx, by, dash)
        alignedTo?.let { canvas.drawLine(it[0].toFloat() - ox, it[1].toFloat() - oy, bx, by, guide) }
        if (startSnapped) drawMark(canvas, if (startMark >= 0) startMark else SNAP_END, ax, ay)
        if (endSnapped) drawMark(canvas, if (endMark >= 0) endMark else SNAP_END, bx, by)
        drawLive(canvas, liveLabel(), bx, by)
    }

    /**
     * Select's part: a dotted outline round each selected line and circle ([selSegs], [selCircles]);
     * while a command's drag is on, the selection's ghost where it would go, the drag with its snap
     * marks, and how far and which way; while a box is dragged, the box.
     */
    private fun drawSelection(canvas: Canvas, ox: Float, oy: Float) {
        var i = 0
        while (i + 3 < selSegs.size) {
            val ax = selSegs[i].toFloat() - ox
            val ay = selSegs[i + 1].toFloat() - oy
            val len = hypot(selSegs[i + 2] - selSegs[i], selSegs[i + 3] - selSegs[i + 1]).toFloat()
            val deg = Math.toDegrees(atan2(selSegs[i + 3] - selSegs[i + 1], selSegs[i + 2] - selSegs[i])).toFloat()
            canvas.save()
            canvas.translate(ax, ay)
            canvas.rotate(deg)
            canvas.drawRoundRect(-HALO_PX, -HALO_PX, len + HALO_PX, HALO_PX, HALO_PX, HALO_PX, halo)
            canvas.restore()
            i += 4
        }
        i = 0
        while (i + 2 < selCircles.size) {
            val cx = selCircles[i].toFloat() - ox
            val cy = selCircles[i + 1].toFloat() - oy
            val r = selCircles[i + 2].toFloat()
            canvas.drawCircle(cx, cy, r + HALO_PX, halo)
            if (r > 2 * HALO_PX) canvas.drawCircle(cx, cy, r - HALO_PX, halo)
            i += 3
        }
        if (dragging && command == "rotate") {
            drawMark(canvas, if (startMark >= 0) startMark else SNAP_END, x0.toFloat() - ox, y0.toFloat() - oy)
        } else if (dragging) {
            // The ghost: the selection moved by the drag, or for Mirror mirrored across it.
            val ux = x1 - x0
            val uy = y1 - y0
            val uu = ux * ux + uy * uy
            val mirror = command == "mirror"
            val gx = { x: Double, y: Double -> (if (mirror) 2 * x0 + 2 * ((x - x0) * ux + (y - y0) * uy) / uu * ux - x else x + ux).toFloat() - ox }
            val gy = { x: Double, y: Double -> (if (mirror) 2 * y0 + 2 * ((x - x0) * ux + (y - y0) * uy) / uu * uy - y else y + uy).toFloat() - oy }
            if (!mirror || uu > 0) {
                i = 0
                while (i + 3 < selSegs.size) {
                    val ax = selSegs[i]
                    val ay = selSegs[i + 1]
                    val bx = selSegs[i + 2]
                    val by = selSegs[i + 3]
                    canvas.drawLine(gx(ax, ay), gy(ax, ay), gx(bx, by), gy(bx, by), dash)
                    i += 4
                }
                i = 0
                while (i + 2 < selCircles.size) {
                    val cx = selCircles[i]
                    val cy = selCircles[i + 1]
                    canvas.drawCircle(gx(cx, cy), gy(cx, cy), selCircles[i + 2].toFloat(), dash)
                    i += 3
                }
            }
            val ax = x0.toFloat() - ox
            val ay = y0.toFloat() - oy
            val bx = x1.toFloat() - ox
            val by = y1.toFloat() - oy
            canvas.drawLine(ax, ay, bx, by, guide)
            if (startSnapped) drawMark(canvas, if (startMark >= 0) startMark else SNAP_END, ax, ay)
            if (endSnapped) drawMark(canvas, if (endMark >= 0) endMark else SNAP_END, bx, by)
            // How far it goes; a mirror line's length means nothing.
            if (!mirror) drawLive(canvas, liveLabel(), bx, by)
        }
        if (boxing && hypot(penX - downX, penY - downY) >= MIN_LINE_PX) {
            canvas.drawRect(
                minOf(downX, penX).toFloat() - ox, minOf(downY, penY).toFloat() - oy,
                maxOf(downX, penX).toFloat() - ox, maxOf(downY, penY).toFloat() - oy, guide,
            )
        }
    }

    /**
     * Tells JS what Select did ("ToScaleDraftSelect"): a "tap" at the pen's down point, a "box"
     * dragged (left top right bottom), or a command's drag ("move", "copy", "array", the spacing
     * of Array's copies, or "mirror", the line to mirror across: x0 y0 x1 y1, snapped), or
     * "rotate", the point to turn about (x0 y0).
     */
    private fun sendSelect(kind: String) {
        val map = Arguments.createMap()
        map.putString("kind", kind)
        when (kind) {
            "tap" -> {
                map.putDouble("x", downX)
                map.putDouble("y", downY)
            }
            "box" -> {
                map.putDouble("left", minOf(downX, penX))
                map.putDouble("top", minOf(downY, penY))
                map.putDouble("right", maxOf(downX, penX))
                map.putDouble("bottom", maxOf(downY, penY))
            }
            else -> {
                map.putDouble("x0", x0)
                map.putDouble("y0", y0)
                map.putDouble("x1", x1)
                map.putDouble("y1", y1)
                map.putDouble("value", value)
                map.putBoolean("startSnapped", startSnapped)
                map.putBoolean("endSnapped", endSnapped)
                map.putBoolean("angleSnapped", angleSnapped)
                map.putBoolean("lengthSnapped", lengthSnapped)
            }
        }
        map.putInt("moves", moves)
        map.putDouble("ms", (SystemClock.uptimeMillis() - t0).toDouble())
        emit(SELECT_EVENT, map)
    }

    /** The label ToScale will write, plus the angle when it isn't a multiple of 45°. */
    private fun liveLabel(): String {
        val base = labelText(value, metric)
        if (doorStroke) return base // always 45° or 135° off its wall
        val deg = Math.toDegrees(atan2(-(y1 - y0), x1 - x0)).let { if (it < 0) it + 360 else it }
        val off45 = abs(deg / 45.0 - Math.round(deg / 45.0)) * 45.0
        return if (value > 0 && off45 > 0.5) "$base  ${Math.round(deg) % 360}°" else base
    }

    /**
     * Sends the kept line to JS, with its id: a dashed one's dashes (from [dashLayout]), a door's
     * arc dots (from [arcDots]).
     */
    private fun send(k: Kept) {
        val map = Arguments.createMap()
        val dashes = k.dashes
        val dots = k.arc
        map.putInt("id", k.id)
        if (dashes != null) {
            val arr = Arguments.createArray()
            for (v in dashes) arr.pushDouble(v)
            map.putBoolean("dashed", true)
            map.putArray("dashes", arr)
        }
        if (dots != null) {
            val arr = Arguments.createArray()
            for (v in dots) arr.pushDouble(v)
            map.putBoolean("door", true)
            map.putArray("dots", arr)
        }
        map.putDouble("x0", k.seg[0])
        map.putDouble("y0", k.seg[1])
        map.putDouble("x1", k.seg[2])
        map.putDouble("y1", k.seg[3])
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
        emit(EVENT, map)
    }

    /** Tells JS the tool changed ("ToScaleDraftTool", {tool}), for the log. */
    private fun sendTool() {
        val map = Arguments.createMap()
        map.putString("tool", TOOL_NAMES[tool])
        emit(TOOL_EVENT, map)
    }

    private fun emit(event: String, map: com.facebook.react.bridge.WritableMap) {
        reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(event, map)
    }

    companion object {
        const val EVENT = "ToScaleDraftLine"
        const val TOOL_EVENT = "ToScaleDraftTool"
        const val UNDO_EVENT = "ToScaleDraftUndo"
        const val TRIM_EVENT = "ToScaleDraftTrim"
        const val SHAPE_EVENT = "ToScaleDraftShape"
        const val GEAR_EVENT = "ToScaleDraftGear"
        const val DIM_EVENT = "ToScaleDraftDim"
        const val MEASURE_EVENT = "ToScaleDraftMeasure"
        const val AREA_EVENT = "ToScaleDraftArea"
        const val SELECT_EVENT = "ToScaleDraftSelect"
        const val EXTEND_EVENT = "ToScaleDraftExtend"
        const val CORNER_EVENT = "ToScaleDraftCorner"
        private const val TAG = "ToScaleDraft"
        private const val MM_PER_IN = 25.4

        /**
         * The toolbar's tools ([tool]), top down: solid lines, dashed ones (overhangs), rectangles,
         * regular polygons, circles, doors (entryways), Offset, Trim, Dim, Measure, Area, Select and
         * Corner.
         * Their names are draft.ts's DraftTool.
         */
        const val LINE = 0
        const val DASHED = 1
        const val RECT = 2
        const val POLYGON = 3
        const val CIRCLE = 4
        const val DOOR = 5
        const val OFFSET = 6
        const val TRIM = 7
        const val DIM = 8
        const val MEASURE = 9
        const val AREA = 10
        const val SELECT = 11
        const val CORNER = 12
        val TOOL_NAMES = arrayOf("line", "dashed", "rect", "polygon", "circle", "door", "offset", "trim", "dim", "measure", "area", "select", "corner")

        /** How far out from a selected line or circle Select's dotted frame runs, in px. */
        private const val HALO_PX = 9f

        /** Measure: a point this near a line is on it; lines this near parallel (degrees) get a gap. */
        private const val ON_LINE_PX = 1.5
        private const val PARALLEL_DEG = 1.0

        /** The view on screen, for [DraftModule]: JS's Dim edits and hints reach it through this. */
        @Volatile
        var current: java.lang.ref.WeakReference<DraftView>? = null

        /** What a point snapped to ([snapAt]), for its mark: an end, a midpoint, a crossing, or a point on a line. */
        const val SNAP_END = 0
        const val SNAP_MID = 1
        const val SNAP_CROSS = 2
        const val SNAP_ON = 3

        /**
         * Trim: another line's end or a door's shut point this near a line is on it (the page's ends
         * read back a pixel or so out); one this near the line's own end is that end; and a piece left
         * shorter than this goes too.
         */
        private const val BREAK_PX = 3.0
        private const val END_PX = 1.5
        private const val MIN_PIECE_PX = 2.0

        /** How far past a line's ink, each side, Trim paints over it (the e-ink's soft edge). */
        private const val BLANK_PAD_PX = 2.0

        /** How far past an old label's text, each side, Trim paints over it. */
        private const val MASK_PAD_PX = 2f

        private val COS45 = Math.sqrt(0.5)

        /** A door's arc is dotted: a dot (DASH_W round) about every this many px along it. */
        private const val DOT_STEP_PX = 9.0

        private const val HINT_MS = 2500L

        /**
         * A label as the note draws a text box of font 30: its text size; how far in from the box's
         * edge left- or right-aligned text starts; how far right of the middle centred text sits; and
         * how far down of the middle the text sits. Matched to the note's own text on screen, to the
         * pixel, on TSProbe pages 26 and 27 (2026-12-05): the same font and size ("10ft 8in" is 96 x
         * 23 px of ink in both).
         */
        private const val LABEL_TEXT_PX = 30f
        private const val LABEL_PAD_PX = 15f
        private const val LABEL_CENTRE_SHIFT_PX = -1f
        private const val LABEL_DROP_PX = 1f

        /**
         * A door's arc, centred on the hinge (hx, hy), from the leaf's free end (ex, ey) to where the
         * door would close (cx, cy), the short way round, as dots: x0 y0 x1 y1 in turn, each a pixel
         * along the arc in whole px, so the note draws each as a round dot [DASH_W] across. The free
         * end gets none (the leaf ends there); the closed end gets the last.
         */
        fun arcDots(hx: Double, hy: Double, ex: Double, ey: Double, cx: Double, cy: Double): DoubleArray {
            val r = hypot(ex - hx, ey - hy)
            val a0 = atan2(ey - hy, ex - hx)
            var sweep = atan2(cy - hy, cx - hx) - a0
            while (sweep > Math.PI) sweep -= 2 * Math.PI
            while (sweep < -Math.PI) sweep += 2 * Math.PI
            val n = max(2L, Math.round(abs(sweep) * r / DOT_STEP_PX)).toInt()
            val turn = if (sweep < 0) -1.0 else 1.0
            val out = DoubleArray(n * 4)
            for (i in 1..n) {
                val a = a0 + sweep * i / n
                val px = if (i == n) cx else Math.round(hx + r * cos(a)).toDouble()
                val py = if (i == n) cy else Math.round(hy + r * sin(a)).toDouble()
                // One component of a unit tangent is at least 0.7, so the dot is never a point.
                out[(i - 1) * 4] = px
                out[(i - 1) * 4 + 1] = py
                out[(i - 1) * 4 + 2] = px + Math.round(-sin(a) * turn)
                out[(i - 1) * 4 + 3] = py + Math.round(cos(a) * turn)
            }
            return out
        }

        /** The frame round the tool in use: as the note toolbar's, 2 dp wide with 6 dp corners. */
        private const val FRAME_W = 4f
        private const val FRAME_R = 11f

        /**
         * The dashed look, of the line that follows the pen and of a kept dashed line: dashes and
         * gaps as seen, in px, and the width. draft.ts has the same numbers (DASH_PX, DASH_GAP_PX,
         * DASH_INK_PX): it writes the dashes at this width and joins them back up when it reads them.
         */
        const val DASH_PX = 12
        const val GAP_PX = 8
        const val DASH_W = 3f

        /** The note draws a line's ends round, half its width past each end. */
        private const val DASH_ROUND_ENDS = true

        /**
         * A dashed line from (x0, y0) to (x1, y1) as its dashes, x0 y0 x1 y1 in turn, in whole px: the
         * straight lines the note gets. It starts and ends on a dash, so corners close; the gaps stay
         * [GAP_PX] and the dashes stretch or shrink to fit, a whole number of them, at least two.
         * Round ends add half the width at each end, so each dash is that much shorter than it looks.
         */
        fun dashLayout(x0: Double, y0: Double, x1: Double, y1: Double): DoubleArray {
            val len = hypot(x1 - x0, y1 - y0)
            val ux = (x1 - x0) / len
            val uy = (y1 - y0) / len
            val n = max(2L, Math.round((len + GAP_PX) / (DASH_PX + GAP_PX))).toInt()
            val gap = minOf(GAP_PX.toDouble(), len / 3)
            val seen = (len - (n - 1) * gap) / n
            val inset = if (DASH_ROUND_ENDS) minOf(DASH_W / 2.0, max(0.0, (seen - 1) / 2)) else 0.0
            val out = DoubleArray(n * 4)
            for (i in 0 until n) {
                val s = i * (seen + gap) + inset
                val e = i * (seen + gap) + seen - inset
                var ax = Math.round(x0 + ux * s).toDouble()
                var ay = Math.round(y0 + uy * s).toDouble()
                var bx = Math.round(x0 + ux * e).toDouble()
                var by = Math.round(y0 + uy * e).toDouble()
                if (ax == bx && ay == by) {
                    // Too short to round to two points: a pixel along the line's main direction.
                    if (abs(ux) >= abs(uy)) bx += Math.signum(ux) else by += Math.signum(uy)
                }
                out[i * 4] = ax
                out[i * 4 + 1] = ay
                out[i * 4 + 2] = bx
                out[i * 4 + 3] = by
            }
            return out
        }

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
