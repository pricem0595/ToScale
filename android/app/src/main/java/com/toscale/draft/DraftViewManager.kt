package com.toscale.draft

import com.facebook.react.bridge.ReadableArray
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp

/** `<ToScaleDraftView ... />` (App.tsx). Old architecture (newArchEnabled=false): a plain view manager. */
class DraftViewManager : SimpleViewManager<DraftView>() {
    override fun getName(): String = "ToScaleDraftView"

    override fun createViewInstance(context: ThemedReactContext): DraftView = DraftView(context)

    @ReactProp(name = "scaleN", defaultDouble = 50.0)
    fun setScaleN(view: DraftView, value: Double) {
        view.scaleN = value
    }

    @ReactProp(name = "unit")
    fun setUnit(view: DraftView, value: String?) {
        view.metric = value == "mm"
    }

    @ReactProp(name = "pxPerMm", defaultDouble = 11.811)
    fun setPxPerMm(view: DraftView, value: Double) {
        view.pxPerMm = value
    }

    @ReactProp(name = "step", defaultDouble = 0.0)
    fun setStep(view: DraftView, value: Double) {
        view.step = value
    }

    @ReactProp(name = "snapDeg", defaultDouble = 4.0)
    fun setSnapDeg(view: DraftView, value: Double) {
        view.snapDeg = value
    }

    @ReactProp(name = "segs")
    fun setSegs(view: DraftView, value: ReadableArray?) {
        view.pageSegs = if (value == null) DoubleArray(0) else DoubleArray(value.size()) { value.getDouble(it) }
    }

    @ReactProp(name = "ends")
    fun setEnds(view: DraftView, value: ReadableArray?) {
        view.pageEnds = if (value == null) DoubleArray(0) else DoubleArray(value.size()) { value.getDouble(it) }
    }

    @ReactProp(name = "circles")
    fun setCircles(view: DraftView, value: ReadableArray?) {
        view.pageCircles = if (value == null) DoubleArray(0) else DoubleArray(value.size()) { value.getDouble(it) }
    }

    @ReactProp(name = "sides", defaultInt = 6)
    fun setSides(view: DraftView, value: Int) {
        view.sides = value
    }

    @ReactProp(name = "segW")
    fun setSegW(view: DraftView, value: ReadableArray?) {
        view.segW = if (value == null) DoubleArray(0) else DoubleArray(value.size()) { value.getDouble(it) }
    }

    @ReactProp(name = "segTrim")
    fun setSegTrim(view: DraftView, value: ReadableArray?) {
        view.segTrim = if (value == null) IntArray(0) else IntArray(value.size()) { value.getInt(it) }
    }

    /** Old labels to paint over, as labels are given. */
    @ReactProp(name = "masks")
    fun setMasks(view: DraftView, value: ReadableArray?) {
        view.masks = labelsOf(value)
    }

    @ReactProp(name = "areaRight", defaultInt = 1305)
    fun setAreaRight(view: DraftView, value: Int) {
        view.areaRight = value
    }

    @ReactProp(name = "areaBottom", defaultInt = 1773)
    fun setAreaBottom(view: DraftView, value: Int) {
        view.areaBottom = value
    }

    @ReactProp(name = "inkWidth", defaultFloat = 6f)
    fun setInkWidth(view: DraftView, value: Float) {
        view.inkWidth = value
    }

    @ReactProp(name = "toolRects")
    fun setToolRects(view: DraftView, value: ReadableArray?) {
        view.toolRects = if (value == null) IntArray(0) else IntArray(value.size()) { value.getInt(it) }
    }

    @ReactProp(name = "undoRect")
    fun setUndoRect(view: DraftView, value: ReadableArray?) {
        view.undoRect = if (value == null) IntArray(0) else IntArray(value.size()) { value.getInt(it) }
    }

    /** The session's labels (store.ts DraftLabel): {id, text, left, top, right, bottom, align, leader?}. */
    @ReactProp(name = "labels")
    fun setLabels(view: DraftView, value: ReadableArray?) {
        view.labels = labelsOf(value)
    }

    private fun labelsOf(value: ReadableArray?): List<DraftView.Label> {
        val out = mutableListOf<DraftView.Label>()
        if (value != null) {
            for (i in 0 until value.size()) {
                val m = value.getMap(i) ?: continue
                if (!m.hasKey("id") || !m.hasKey("text")) continue
                out.add(
                    DraftView.Label(
                        m.getInt("id"),
                        m.getString("text") ?: "",
                        m.getDouble("left").toFloat(),
                        m.getDouble("top").toFloat(),
                        m.getDouble("right").toFloat(),
                        m.getDouble("bottom").toFloat(),
                        if (m.hasKey("align")) m.getInt("align") else 1,
                        if (m.hasKey("leader") && !m.isNull("leader")) m.getArray("leader")?.toArrayList()?.map { it as Double }?.toDoubleArray() else null,
                    ),
                )
            }
        }
        return out
    }

    /** Select's selection: its lines, x0 y0 x1 y1 in turn, and circles, x y r in turn (0.14.0). */
    @ReactProp(name = "selSegs")
    fun setSelSegs(view: DraftView, value: ReadableArray?) {
        view.selSegs = if (value == null) DoubleArray(0) else DoubleArray(value.size()) { value.getDouble(it) }
    }

    @ReactProp(name = "selCircles")
    fun setSelCircles(view: DraftView, value: ReadableArray?) {
        view.selCircles = if (value == null) DoubleArray(0) else DoubleArray(value.size()) { value.getDouble(it) }
    }

    /** What a drag with Select does: "move", "copy", or "". */
    @ReactProp(name = "command")
    fun setCommand(view: DraftView, value: String?) {
        view.command = value ?: ""
    }

    @ReactProp(name = "extend", defaultBoolean = false)
    fun setExtend(view: DraftView, value: Boolean) {
        view.extend = value
    }

    @ReactProp(name = "gearRect")
    fun setGearRect(view: DraftView, value: ReadableArray?) {
        view.gearRect = if (value == null) IntArray(0) else IntArray(value.size()) { value.getInt(it) }
    }

    @ReactProp(name = "fastInk", defaultBoolean = true)
    fun setFastInk(view: DraftView, value: Boolean) {
        view.fastInk = value
    }

    @ReactProp(name = "locked", defaultBoolean = false)
    fun setLocked(view: DraftView, value: Boolean) {
        view.locked = value
    }

    @ReactProp(name = "penOnly", defaultBoolean = true)
    fun setPenOnly(view: DraftView, value: Boolean) {
        view.penOnly = value
    }
}
