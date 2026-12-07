package com.toscale.draft

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

/**
 * ToScale's native code: Draft mode's view and its module (Dim's edits), a wait that works while the
 * plugin view is closed, and the sticker conversion off React Native's native-modules thread. Added
 * by hand in MainApplication.kt, where the plugin build finds it.
 */
class DraftPackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
        listOf(WaitModule(reactContext), StickerModule(reactContext), DraftModule(reactContext))

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
        listOf(DraftViewManager())
}
