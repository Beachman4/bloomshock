package expo.modules.bloomshockshare

import android.content.ClipData
import android.content.Intent
import android.net.Uri
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** React Native's Share drops images on Android. This sends the picture and the link in one intent. */
class BloomshockShareModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("BloomshockShare")

    Function("share") { message: String, contentUri: String, title: String ->
      val activity = appContext.currentActivity ?: throw Exceptions.MissingActivity()
      val image = Uri.parse(contentUri)
      val send = Intent(Intent.ACTION_SEND).apply {
        type = "image/png"
        putExtra(Intent.EXTRA_STREAM, image)
        putExtra(Intent.EXTRA_TEXT, message)
        clipData = ClipData.newRawUri(null, image)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      val chooser = Intent.createChooser(send, title).apply {
        clipData = ClipData.newRawUri(null, image)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      activity.startActivity(chooser)
    }
  }
}
