package expo.modules.orcadeviceagent

import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URL

private val BUNDLED_ASSETS = setOf(
  "orchimera-local-agent.py",
  "orchimera-net-proxy.py",
  "orchimera-install-agents.sh",
  "orchimera-phone-mcp.py"
)

class OrcaDeviceAgentModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("OrcaDeviceAgent")
    AsyncFunction("setupScript") {
      requireNotNull(appContext.reactContext).assets.open("orchimera-local-agent.py")
        .bufferedReader().use { it.readText() }
    }
    AsyncFunction("asset") { name: String ->
      require(name in BUNDLED_ASSETS) { "Unknown asset" }
      requireNotNull(appContext.reactContext).assets.open(name).bufferedReader().use { it.readText() }
    }
    AsyncFunction("runInTermux") { label: String, script: String ->
      require(script.toByteArray().size <= 131072)
      val context = requireNotNull(appContext.reactContext)
      require(context.checkSelfPermission("com.termux.permission.RUN_COMMAND") == PackageManager.PERMISSION_GRANTED) {
        "本人がAndroidアプリ情報でTermuxコマンド実行を許可してください"
      }
      context.startService(Intent("com.termux.RUN_COMMAND").apply {
        component = ComponentName("com.termux", "com.termux.app.RunCommandService")
        putExtra("com.termux.RUN_COMMAND_PATH", "/data/data/com.termux/files/usr/bin/bash")
        putExtra("com.termux.RUN_COMMAND_ARGUMENTS", arrayOf("-lc", script))
        putExtra("com.termux.RUN_COMMAND_WORKDIR", "/data/data/com.termux/files/home")
        putExtra("com.termux.RUN_COMMAND_BACKGROUND", false)
        putExtra("com.termux.RUN_COMMAND_SESSION_ACTION", "0")
        putExtra("com.termux.RUN_COMMAND_COMMAND_LABEL", label.take(64))
      })
      // Termux may not be allowed to raise its own activity from the background; we are foreground.
      context.packageManager.getLaunchIntentForPackage("com.termux")?.let {
        it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        (appContext.currentActivity ?: context).startActivity(it)
      }
      true
    }
    Function("deviceInfo") {
      mapOf("manufacturer" to Build.MANUFACTURER, "model" to Build.MODEL,
        "android" to Build.VERSION.RELEASE, "sdk" to Build.VERSION.SDK_INT,
        "abis" to Build.SUPPORTED_ABIS.toList())
    }
    AsyncFunction("launch") { token: String ->
      require(Regex("[A-Za-z0-9_-]{43,128}").matches(token)) { "Invalid pairing token" }
      val context = requireNotNull(appContext.reactContext)
      require(context.checkSelfPermission("com.termux.permission.RUN_COMMAND") == PackageManager.PERMISSION_GRANTED) {
        "本人がAndroidアプリ情報でTermuxコマンド実行を許可してください"
      }
      val intent = Intent("com.termux.RUN_COMMAND").apply {
        component = ComponentName("com.termux", "com.termux.app.RunCommandService")
        putExtra("com.termux.RUN_COMMAND_PATH", "/data/data/com.termux/files/usr/bin/python")
        putExtra("com.termux.RUN_COMMAND_ARGUMENTS", arrayOf(
          "/data/data/com.termux/files/home/.local/share/orchimera/local_agent.py"))
        putExtra("com.termux.RUN_COMMAND_STDIN", "$token\n")
        putExtra("com.termux.RUN_COMMAND_WORKDIR", "/data/data/com.termux/files/home")
        putExtra("com.termux.RUN_COMMAND_BACKGROUND", true)
        putExtra("com.termux.RUN_COMMAND_COMMAND_LABEL", "Orchimera device agent")
      }
      context.startService(intent)
      // Service acceptance is not proof of broker readiness; UI must poll snapshot.
      true
    }
    AsyncFunction("request") { token: String, operation: String, body: String ->
      require(Regex("[A-Za-z0-9_-]{43,128}").matches(token))
      require(operation in setOf("snapshot", "start", "input", "stop", "plan", "proposal", "execute"))
      require(body.toByteArray().size <= 65536)
      val connection = URL("http://127.0.0.1:18764/$operation").openConnection(Proxy.NO_PROXY) as HttpURLConnection
      try {
        connection.requestMethod = "POST"
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 2000
        connection.readTimeout = 4000
        connection.doOutput = true
        connection.setRequestProperty("Authorization", "Bearer $token")
        connection.setRequestProperty("Content-Type", "application/json")
        connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
        require(connection.responseCode == 200) { "Device agent refused request" }
        val bytes = connection.inputStream.use { it.readNBytes(524289) }
        require(bytes.size <= 524288)
        bytes.toString(Charsets.UTF_8)
      } finally {
        connection.disconnect()
      }
    }
    Function("openOwnerSettings") {
      val activity = requireNotNull(appContext.currentActivity)
      activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
        Uri.parse("package:${activity.packageName}")))
    }
    Function("openDeviceSettings") {
      requireNotNull(appContext.currentActivity).startActivity(Intent(Settings.ACTION_SETTINGS))
    }
  }
}
