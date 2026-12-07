package expo.modules.orcahubupdater

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.net.Uri
import android.provider.Settings
import androidx.core.content.ContextCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

private const val STATUS_ACTION = "jp.walkers.orcahub.action.UPDATE_INSTALL_STATUS"
private const val TIMEOUT_MS = 30_000

/** Installs a newer build of this app from a URL, so updating needs no USB cable. */
class OrcaHubUpdaterModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw CodedException("ERR_NO_CONTEXT", "No context", null)

  override fun definition() = ModuleDefinition {
    Name("OrcaHubUpdater")

    Function("installedVersionCode") {
      context.packageManager.getPackageInfo(context.packageName, 0).longVersionCode.toDouble()
    }

    Function("canInstallPackages") { context.packageManager.canRequestPackageInstalls() }

    Function("openInstallPermissionSettings") {
      context.startActivity(
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      )
    }

    // Resolves once the system install prompt is up; the app is then replaced and restarted.
    AsyncFunction("downloadAndInstall") { url: String, promise: Promise ->
      thread(name = "orcahub-update") {
        try {
          install(url, promise)
        } catch (error: Exception) {
          promise.reject(CodedException("ERR_UPDATE", error.message ?: error.toString(), error))
        }
      }
    }
  }

  private fun install(url: String, promise: Promise) {
    val ctx = context
    val installer = ctx.packageManager.packageInstaller
    val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
      .apply { setAppPackageName(ctx.packageName) }
    val sessionId = installer.createSession(params)
    val connection = (URL(url).openConnection() as HttpURLConnection).apply {
      connectTimeout = TIMEOUT_MS
      readTimeout = TIMEOUT_MS
    }
    try {
      if (connection.responseCode != HttpURLConnection.HTTP_OK) {
        throw IllegalStateException("Download failed: HTTP ${connection.responseCode}")
      }
      installer.openSession(sessionId).use { session ->
        // Why: streamed straight into the session, so no APK copy sits in app storage.
        session.openWrite("base.apk", 0, connection.contentLengthLong).use { out ->
          connection.inputStream.use { it.copyTo(out) }
          session.fsync(out)
        }
        registerStatusReceiver(ctx, promise)
        val pending = PendingIntent.getBroadcast(
          ctx,
          sessionId,
          Intent(STATUS_ACTION).setPackage(ctx.packageName),
          // Why mutable: the installer writes the status extras into this intent.
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        )
        session.commit(pending.intentSender)
      }
    } catch (error: Exception) {
      installer.abandonSession(sessionId)
      throw error
    } finally {
      connection.disconnect()
    }
  }

  private fun registerStatusReceiver(ctx: Context, promise: Promise) {
    val settled = AtomicBoolean(false)
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(receiverContext: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
          @Suppress("DEPRECATION")
          val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
          confirm?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)?.let(receiverContext::startActivity)
          if (settled.compareAndSet(false, true)) {
            promise.resolve("pending-user-action")
          }
          return
        }
        receiverContext.unregisterReceiver(this)
        // Why: once the prompt resolved the promise, a later cancel is seen by the JS re-check.
        if (status != PackageInstaller.STATUS_SUCCESS && settled.compareAndSet(false, true)) {
          val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "status $status"
          promise.reject(CodedException("ERR_INSTALL", message, null))
        }
      }
    }
    ContextCompat.registerReceiver(
      ctx,
      receiver,
      IntentFilter(STATUS_ACTION),
      ContextCompat.RECEIVER_NOT_EXPORTED
    )
  }
}
