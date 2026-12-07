package expo.modules.orcaphonecontrol

import android.content.Context

data class PhoneControlLogEntry(val time: Long, val action: String, val target: String, val result: String)

object PhoneControlState {
  private const val PREFS = "orca_phone_control"
  private const val TOKEN_KEY = "token"
  private const val LOG_LIMIT = 20
  val tokenPattern = Regex("[A-Za-z0-9_-]{43,128}")
  private val log = ArrayDeque<PhoneControlLogEntry>()

  @Volatile var service: OrcaPhoneControlService? = null

  // The service may be bound by the system before JS runs, so the token must outlive the JS process.
  fun saveToken(context: Context, token: String) {
    require(tokenPattern.matches(token)) { "Invalid phone control token" }
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(TOKEN_KEY, token).apply()
  }

  fun token(context: Context): String? =
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(TOKEN_KEY, null)

  // Never pass typed text here: the log is shown on screen and must not hold what the AI entered.
  fun record(action: String, target: String, result: String) {
    synchronized(log) {
      log.addFirst(PhoneControlLogEntry(System.currentTimeMillis(), action, target.take(80), result))
      while (log.size > LOG_LIMIT) {
        log.removeLast()
      }
    }
  }

  fun entries(): List<PhoneControlLogEntry> = synchronized(log) { log.toList() }
}
