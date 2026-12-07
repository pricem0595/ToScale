package com.toscale.draft

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.UiThreadUtil

/**
 * JS's way to Draft's view for what JS works out itself: Dim's edits, which become one of the
 * view's Undo steps ([DraftView.applyEdit]), and hints by the pen. Both run on the UI thread, where
 * the view takes its touches, so an edit never lands mid-stroke.
 */
class DraftModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    override fun getName() = "ToScaleDraft"

    /** Resolves true once the view has the edit, false if there's no view or it refused. */
    @ReactMethod
    fun edit(e: ReadableMap, promise: Promise) {
        UiThreadUtil.runOnUiThread {
            val view = DraftView.current?.get()
            promise.resolve(try {
                view?.applyEdit(e) ?: false
            } catch (t: Throwable) {
                false
            })
        }
    }

    @ReactMethod
    fun hint(text: String, x: Double, y: Double) {
        UiThreadUtil.runOnUiThread { DraftView.current?.get()?.hintAt(text, x, y) }
    }
}
