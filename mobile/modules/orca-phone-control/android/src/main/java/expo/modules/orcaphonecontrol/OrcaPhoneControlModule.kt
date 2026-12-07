package expo.modules.orcaphonecontrol

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class OrcaPhoneControlModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("OrcaPhoneControl")
    Function("isServiceEnabled") {
      serviceEnabled(requireNotNull(appContext.reactContext))
    }
    Function("openAccessibilitySettings") {
      requireNotNull(appContext.currentActivity).startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
    }
    Function("setToken") { token: String ->
      PhoneControlState.saveToken(requireNotNull(appContext.reactContext), token)
      true
    }
    Function("status") {
      val service = PhoneControlState.service
      mapOf(
        "enabled" to serviceEnabled(requireNotNull(appContext.reactContext)),
        "listening" to (service?.listening == true),
        "pending" to (service?.pending == true),
        "log" to PhoneControlState.entries().map {
          mapOf("time" to it.time.toDouble(), "action" to it.action, "target" to it.target, "result" to it.result)
        }
      )
    }
  }

  private fun serviceEnabled(context: Context): Boolean {
    val ours = ComponentName(context, OrcaPhoneControlService::class.java)
    val enabled = Settings.Secure.getString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
      ?: return false
    return enabled.split(':').any { ComponentName.unflattenFromString(it) == ours }
  }
}
