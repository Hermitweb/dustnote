package com.dustnote

import android.app.Application
import android.util.Log
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeHost
import com.facebook.react.ReactPackage
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.load
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import com.facebook.react.defaults.DefaultReactNativeHost
import com.facebook.soloader.SoLoader

class MainApplication : Application(), ReactApplication {

  override val reactNativeHost: ReactNativeHost =
      object : DefaultReactNativeHost(this) {
        override fun getPackages(): List<ReactPackage> =
          PackageList(this).packages.apply {
            add(ScreenshotPackage())
            add(HotUpdatePackage())
          }

        override fun getJSMainModuleName(): String = "index"

        /**
         * 热更新：有已安装的 JS 包就加载它，否则返回 null 走 APK 内置包。
         * 见 HotUpdateCore.selectBundleForLaunch（启动失败自动回退的逻辑在那里）。
         */
        override fun getJSBundleFile(): String? =
          HotUpdateLauncher.selectBundle(this@MainApplication)

        override fun getUseDeveloperSupport(): Boolean = BuildConfig.DEBUG

        override val isNewArchEnabled: Boolean = BuildConfig.IS_NEW_ARCHITECTURE_ENABLED
        override val isHermesEnabled: Boolean = BuildConfig.IS_HERMES_ENABLED
      }

  override val reactHost: ReactHost
    get() = getDefaultReactHost(applicationContext, reactNativeHost)

  override fun onCreate() {
    super.onCreate()
    try {
      SoLoader.init(this, false)
      if (BuildConfig.IS_NEW_ARCHITECTURE_ENABLED) {
        load()
      }
    } catch (t: Throwable) {
      // SoLoader 初始化失败时记录日志但不崩溃
      Log.e("DustNote", "SoLoader init failed", t)
    }
  }
}