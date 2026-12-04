package com.toscale.draft

import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * A pause that works while the plugin view is closed. JS timers stall then, but a native promise
 * still resolves, so ToScale can wait a moment after a pen lift for the note app's lasso to appear.
 */
class WaitModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private val handler = Handler(Looper.getMainLooper())

    override fun getName() = "ToScaleWait"

    @ReactMethod
    fun wait(ms: Double, promise: Promise) {
        handler.postDelayed({ promise.resolve(null) }, ms.toLong().coerceIn(0L, 5000L))
    }
}
