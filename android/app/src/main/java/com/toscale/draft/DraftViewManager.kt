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

    @ReactProp(name = "ends")
    fun setEnds(view: DraftView, value: ReadableArray?) {
        view.pageEnds = if (value == null) DoubleArray(0) else DoubleArray(value.size()) { value.getDouble(it) }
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

    @ReactProp(name = "penOnly", defaultBoolean = true)
    fun setPenOnly(view: DraftView, value: Boolean) {
        view.penOnly = value
    }
}
