package expo.modules.bloomshockdevice

import android.os.Handler
import android.os.Looper
import com.android.installreferrer.api.InstallReferrerClient
import com.android.installreferrer.api.InstallReferrerStateListener
import com.google.android.play.core.integrity.IntegrityManagerFactory
import com.google.android.play.core.integrity.StandardIntegrityManager.PrepareIntegrityTokenRequest
import com.google.android.play.core.integrity.StandardIntegrityManager.StandardIntegrityTokenRequest
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.atomic.AtomicBoolean

class BloomshockDeviceModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("BloomshockDevice")

    Function("resourceDensity") {
      appContext.reactContext?.resources?.displayMetrics?.density?.toDouble() ?: 0.0
    }

    AsyncFunction("readInstallReferrer") { promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject("REFERRER_UNAVAILABLE", "Android context is unavailable.", null)
        return@AsyncFunction
      }
      val client = InstallReferrerClient.newBuilder(context).build()
      val handler = Handler(Looper.getMainLooper())
      val complete = AtomicBoolean(false)
      fun finish(referrer: String?, failure: Exception? = null) {
        if (!complete.compareAndSet(false, true)) return
        handler.removeCallbacksAndMessages(null)
        runCatching { client.endConnection() }
        if (failure == null) promise.resolve(referrer)
        else promise.reject("REFERRER_UNAVAILABLE", "Google Play install referrer is unavailable.", failure)
      }
      handler.postDelayed({ finish(null, IllegalStateException("Install referrer timed out.")) }, 1500)
      try {
        client.startConnection(object : InstallReferrerStateListener {
          override fun onInstallReferrerSetupFinished(code: Int) {
            when (code) {
              InstallReferrerClient.InstallReferrerResponse.OK -> {
                try {
                  finish(client.installReferrer.installReferrer)
                } catch (failure: Exception) {
                  finish(null, failure)
                }
              }
              InstallReferrerClient.InstallReferrerResponse.FEATURE_NOT_SUPPORTED -> finish(null)
              else -> finish(null, IllegalStateException("Install referrer response: $code"))
            }
          }

          override fun onInstallReferrerServiceDisconnected() {
            finish(null, IllegalStateException("Install referrer service disconnected."))
          }
        })
      } catch (failure: Exception) {
        finish(null, failure)
      }
    }

    AsyncFunction("requestIntegrityToken") { projectNumber: String, requestHash: String, promise: Promise ->
      val context = appContext.reactContext
      val project = projectNumber.toLongOrNull()
      if (context == null || project == null || project <= 0) {
        promise.reject("INTEGRITY_UNAVAILABLE", "Play Integrity is unavailable.", null)
        return@AsyncFunction
      }
      val manager = IntegrityManagerFactory.createStandard(context)
      val prepare = PrepareIntegrityTokenRequest.builder().setCloudProjectNumber(project).build()
      val request = StandardIntegrityTokenRequest.builder().setRequestHash(requestHash).build()
      manager.prepareIntegrityToken(prepare).continueWithTask { task ->
        task.result.request(request)
      }.addOnSuccessListener { token ->
        promise.resolve(token.token())
      }.addOnFailureListener { failure ->
        promise.reject("INTEGRITY_UNAVAILABLE", "Play Integrity could not verify this device.", failure)
      }
    }
  }
}
