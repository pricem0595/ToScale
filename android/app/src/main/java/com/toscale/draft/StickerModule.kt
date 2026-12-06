package com.toscale.draft

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import java.util.concurrent.Executors

/**
 * The SDK's convertElement2Sticker, run on a thread of its own. The SDK runs it on React Native's
 * native-modules thread and holds that thread until the note app has converted every element (about
 * 70 ms each, measured on the Nomad, 2026-12-04), so for a long dashed line nothing else from JS
 * reached native code for seconds: no label, no prop. Here it holds only this thread.
 */
class StickerModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private val thread = Executors.newSingleThreadExecutor()

    override fun getName() = "ToScaleSticker"

    /** As PluginCommAPI.convertElement2Sticker(params); a code -1 error if the SDK's module isn't there. */
    @ReactMethod
    fun convert(params: ReadableMap, promise: Promise) {
        val sdk = try {
            context.getNativeModule(SDK_MODULE)
        } catch (e: Throwable) {
            null
        }
        val method = try {
            sdk?.javaClass?.getMethod("convertElement2Sticker", ReadableMap::class.java, Promise::class.java)
        } catch (e: Throwable) {
            null
        }
        if (sdk == null || method == null) {
            promise.resolve(failure("no $SDK_MODULE.convertElement2Sticker"))
            return
        }
        thread.execute {
            try {
                method.invoke(sdk, params, promise)
            } catch (e: Throwable) {
                promise.resolve(failure("${(e.cause ?: e).javaClass.simpleName}: ${(e.cause ?: e).message}"))
            }
        }
    }

    private fun failure(message: String) = Arguments.createMap().apply {
        putBoolean("success", false)
        putMap("error", Arguments.createMap().apply {
            putInt("code", -1)
            putString("message", message)
        })
    }

    private companion object {
        /** The SDK's own module, as its JS finds it (TurboModuleRegistry.getEnforcing). */
        const val SDK_MODULE = "NativePluginAPI"
    }
}
