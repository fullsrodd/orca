package expo.modules.orcahubkeepalive

import android.content.Intent
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class OrcaHubKeepaliveModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("OrcaHubKeepalive")
    Function("start") {
      val context = appContext.reactContext ?: return@Function false
      context.startForegroundService(Intent(context, OrcaHubKeepaliveService::class.java))
      true
    }
    Function("stop") {
      val context = appContext.reactContext ?: return@Function false
      context.stopService(Intent(context, OrcaHubKeepaliveService::class.java))
    }
  }
}
