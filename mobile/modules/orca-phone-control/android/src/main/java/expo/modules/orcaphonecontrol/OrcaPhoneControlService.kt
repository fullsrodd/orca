package expo.modules.orcaphonecontrol

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Intent
import android.graphics.Path
import android.graphics.Rect
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONObject

class OrcaPhoneControlService : AccessibilityService() {
  private class Plan(
    val action: String,
    val target: String,
    val message: String,
    val ownerOnly: Boolean,
    val perform: () -> JSONObject
  )

  private val main = Handler(Looper.getMainLooper())
  private val busy = AtomicBoolean(false)
  private val nodes = ConcurrentHashMap<String, AccessibilityNodeInfo>()
  private var server: PhoneControlServer? = null
  private var card: PhoneConfirmCard? = null
  @Volatile private var lastPackage = ""

  val listening: Boolean
    get() = server?.listening == true

  val pending: Boolean
    get() = busy.get()

  override fun onServiceConnected() {
    super.onServiceConnected()
    PhoneControlState.service = this
    card = PhoneConfirmCard(this)
    val next = PhoneControlServer({ PhoneControlState.token(this) }, ::handle)
    try {
      next.start()
      server = next
    } catch (_: Exception) {
      PhoneControlState.record("start", "127.0.0.1:${PhoneControlServer.PORT}", "error")
    }
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    val name = event?.packageName?.toString() ?: return
    if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
      lastPackage = name
    }
  }

  override fun onInterrupt() = Unit

  override fun onUnbind(intent: Intent?): Boolean {
    shutdown()
    return super.onUnbind(intent)
  }

  override fun onDestroy() {
    shutdown()
    super.onDestroy()
  }

  private fun shutdown() {
    server?.stop()
    server = null
    main.post { card?.dismiss() }
    nodes.clear()
    if (PhoneControlState.service === this) {
      PhoneControlState.service = null
    }
  }

  private fun handle(operation: String, body: JSONObject): PhoneHttpResponse {
    // One request at a time, so nothing can act while a card waits for the owner.
    if (!busy.compareAndSet(false, true)) {
      return phoneError(409, "busy", "A confirmation is already on screen; wait for the owner.")
    }
    var release = true
    try {
      if (operation == "screen") {
        val root = rootInActiveWindow ?: return phoneError(503, "no_window")
        return PhoneHttpResponse(200, PhoneScreenReader.read(root, nodes).put("app", appLabel(root.packageName?.toString() ?: "")))
      }
      val plan = try {
        plan(operation, body) ?: return phoneError(404, "unknown_operation")
      } catch (error: IllegalArgumentException) {
        return phoneError(400, "invalid", error.message ?: "invalid request")
      } catch (error: IllegalStateException) {
        val refusal = error.message ?: "refused"
        PhoneControlState.record(operation, "", refusal)
        return PhoneHttpResponse(200, JSONObject().put("result", refusal))
      }
      if (plan.ownerOnly) {
        release = false
        showOwnerOnly(plan)
        PhoneControlState.record(plan.action, plan.target, "refused_needs_owner")
        return PhoneHttpResponse(200, JSONObject().put("result", "refused_needs_owner")
          .put("message", "This action must be done by the owner. Ask them to do it on the phone."))
      }
      val answer = confirm(plan.message)
      if (answer != "approved") {
        PhoneControlState.record(plan.action, plan.target, answer)
        return PhoneHttpResponse(200, JSONObject().put("result", "denied").put("reason", answer))
      }
      val outcome = try {
        plan.perform()
      } catch (error: Exception) {
        JSONObject().put("result", "failed").put("message", error.message ?: "failed")
      }
      Thread.sleep(700)
      outcome.put("foreground", currentPackage())
      PhoneControlState.record(plan.action, plan.target, outcome.optString("result"))
      return PhoneHttpResponse(200, outcome)
    } finally {
      if (release) {
        busy.set(false)
      }
    }
  }

  private fun plan(operation: String, body: JSONObject): Plan? {
    val app = appLabel(currentPackage())
    return when (operation) {
      "tap" -> planTap(app, body)
      "type" -> planType(app, body)
      "scroll" -> planScroll(app, body)
      "swipe" -> planSwipe(app, body)
      "back" -> global("back", "「戻る」を押す", GLOBAL_ACTION_BACK)
      "home" -> global("home", "ホーム画面へ移動", GLOBAL_ACTION_HOME)
      "recents" -> global("recents", "最近使ったアプリの一覧を表示", GLOBAL_ACTION_RECENTS)
      "launch" -> planLaunch(body)
      else -> null
    }
  }

  private fun planTap(app: String, body: JSONObject): Plan {
    if (body.has("node")) {
      val node = node(body)
      val name = PhoneScreenReader.label(node)
      val kind = if (PhoneScreenReader.shortClass(node).contains("Button")) "ボタン" else ""
      val rect = PhoneScreenReader.bounds(node)
      return Plan("tap", "$app『$name』", "$app の『${short(name)}』${kind}をタップ",
        PhoneActionRisk.matches(PhoneActionRisk.surroundings(node))) {
        val clickable = PhoneActionRisk.clickableAncestor(node)
        if (clickable?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true) {
          done()
        } else {
          gestureResult(tapPath(rect.exactCenterX(), rect.exactCenterY()), 60)
        }
      }
    }
    val x = coordinate(body, "x")
    val y = coordinate(body, "y")
    val hit = nodeAt(x, y)
    val name = hit?.let { PhoneScreenReader.label(it) }
    val message = if (name != null) "$app の『${short(name)}』（${x.toInt()}, ${y.toInt()}）をタップ"
      else "$app の画面（${x.toInt()}, ${y.toInt()}）をタップ"
    return Plan("tap", "$app『${name ?: "座標"}』", message,
      hit != null && PhoneActionRisk.matches(PhoneActionRisk.surroundings(hit))) {
      gestureResult(tapPath(x, y), 60)
    }
  }

  private fun planType(app: String, body: JSONObject): Plan {
    val node = node(body)
    val text = body.optString("text", "")
    require(text.length <= 2000) { "text is too long" }
    check(node.isEditable) { "not_editable" }
    check(!node.isPassword) { "refused_password" }
    val field = node.hintText?.toString()?.trim()?.takeIf { it.isNotEmpty() }
      ?: node.contentDescription?.toString()?.trim()?.takeIf { it.isNotEmpty() }
      ?: PhoneScreenReader.label(node)
    return Plan("type", "$app『$field』", "$app の『${short(field)}』欄に『${short(text, 200)}』と入力", false) {
      val arguments = Bundle().apply {
        putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
      }
      if (node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, arguments)) done() else failed()
    }
  }

  private fun planScroll(app: String, body: JSONObject): Plan {
    val direction = body.optString("direction")
    val names = mapOf("down" to "下", "up" to "上", "left" to "左", "right" to "右")
    val name = requireNotNull(names[direction]) { "direction must be up, down, left or right" }
    val area = if (body.has("node")) PhoneScreenReader.bounds(node(body)) else screenBounds()
    val cx = area.exactCenterX()
    val cy = area.exactCenterY()
    val dx = area.width() * 0.3f
    val dy = area.height() * 0.3f
    // Scrolling down reveals content below, so the finger travels up.
    val (from, to) = when (direction) {
      "down" -> (cx to cy + dy) to (cx to cy - dy)
      "up" -> (cx to cy - dy) to (cx to cy + dy)
      "right" -> (cx + dx to cy) to (cx - dx to cy)
      else -> (cx - dx to cy) to (cx + dx to cy)
    }
    return Plan("scroll", "$app ${name}", "$app の画面を${name}へスクロール", false) {
      gestureResult(linePath(from.first, from.second, to.first, to.second), 350)
    }
  }

  private fun planSwipe(app: String, body: JSONObject): Plan {
    val x1 = coordinate(body, "x1")
    val y1 = coordinate(body, "y1")
    val x2 = coordinate(body, "x2")
    val y2 = coordinate(body, "y2")
    val duration = body.optLong("duration_ms", 300).coerceIn(50, 3000)
    val start = nodeAt(x1, y1)
    return Plan("swipe", "$app スワイプ",
      "$app の画面を（${x1.toInt()}, ${y1.toInt()}）から（${x2.toInt()}, ${y2.toInt()}）へスワイプ",
      start != null && PhoneActionRisk.matches(PhoneActionRisk.surroundings(start))) {
      gestureResult(linePath(x1, y1, x2, y2), duration)
    }
  }

  private fun planLaunch(body: JSONObject): Plan {
    val target = body.optString("package")
    require(Regex("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z0-9_]+)+").matches(target)) { "invalid package name" }
    val intent = packageManager.getLaunchIntentForPackage(target) ?: throw IllegalStateException("not_installed")
    val app = appLabel(target)
    return Plan("launch", app, "「$app」を起動", false) {
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      startActivity(intent)
      done()
    }
  }

  private fun global(action: String, message: String, id: Int) =
    Plan(action, action, message, false) { if (performGlobalAction(id)) done() else failed() }

  private fun showOwnerOnly(plan: Plan) {
    val release = AtomicBoolean(false)
    val finish: () -> Unit = {
      if (release.compareAndSet(false, true)) {
        busy.set(false)
      }
    }
    main.post {
      val shown = card
      if (shown == null) {
        finish()
      } else {
        shown.show("この操作はご自身で行ってください",
          "${plan.message}\n\n送信・購入・削除などにあたるため、AIからは実行しません。このカードを閉じて、ご自身で操作してください。",
          true) { finish() }
      }
    }
    main.postDelayed({
      if (!release.get()) {
        card?.dismiss()
        finish()
      }
    }, CONFIRM_TIMEOUT_MS)
  }

  private fun confirm(message: String): String {
    val latch = CountDownLatch(1)
    val answer = AtomicReference<String?>(null)
    main.post {
      val shown = card
      if (shown == null) {
        answer.compareAndSet(null, "unavailable")
        latch.countDown()
      } else {
        shown.show("Orchimera のAIが操作の許可を求めています", message, false) { approved ->
          answer.compareAndSet(null, if (approved) "approved" else "rejected")
          latch.countDown()
        }
      }
    }
    if (!latch.await(CONFIRM_TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
      answer.compareAndSet(null, "timeout")
      main.post { card?.dismiss() }
    }
    return answer.get() ?: "timeout"
  }

  private fun node(body: JSONObject): AccessibilityNodeInfo {
    val id = body.optString("node")
    val node = requireNotNull(nodes[id]) { "unknown node $id; call screen again" }
    require(node.refresh() && node.isVisibleToUser) { "node $id is no longer on screen; call screen again" }
    return node
  }

  private fun nodeAt(x: Float, y: Float): AccessibilityNodeInfo? {
    val roots = windows.sortedByDescending { it.layer }.filter {
      Rect().also { rect -> it.getBoundsInScreen(rect) }.contains(x.toInt(), y.toInt())
    }.mapNotNull { it.root }
    for (root in roots) {
      deepestAt(root, x.toInt(), y.toInt(), 0)?.let { return it }
    }
    return null
  }

  private fun deepestAt(node: AccessibilityNodeInfo, x: Int, y: Int, depth: Int): AccessibilityNodeInfo? {
    if (!node.isVisibleToUser || !PhoneScreenReader.bounds(node).contains(x, y)) {
      return null
    }
    if (depth < 40) {
      for (index in node.childCount - 1 downTo 0) {
        val child = node.getChild(index) ?: continue
        deepestAt(child, x, y, depth + 1)?.let { return it }
      }
    }
    return node
  }

  private fun coordinate(body: JSONObject, key: String): Float {
    require(body.has(key)) { "$key is required" }
    val value = body.getDouble(key).toFloat()
    val screen = screenBounds()
    val limit = if (key.startsWith("x")) screen.width() else screen.height()
    require(value >= 0 && value < limit) { "$key is outside the screen" }
    return value
  }

  private fun screenBounds(): Rect {
    val union = Rect()
    windows.forEach { window -> union.union(Rect().also { window.getBoundsInScreen(it) }) }
    if (!union.isEmpty) {
      return union
    }
    val metrics = resources.displayMetrics
    return Rect(0, 0, metrics.widthPixels, metrics.heightPixels)
  }

  private fun tapPath(x: Float, y: Float) = Path().apply { moveTo(x, y) }

  private fun linePath(x1: Float, y1: Float, x2: Float, y2: Float) = Path().apply {
    moveTo(x1, y1)
    lineTo(x2, y2)
  }

  private fun gestureResult(path: Path, duration: Long): JSONObject {
    val gesture = GestureDescription.Builder()
      .addStroke(GestureDescription.StrokeDescription(path, 0, duration))
      .build()
    val latch = CountDownLatch(1)
    val completed = AtomicBoolean(false)
    main.post {
      val accepted = dispatchGesture(gesture, object : GestureResultCallback() {
        override fun onCompleted(gestureDescription: GestureDescription?) {
          completed.set(true)
          latch.countDown()
        }

        override fun onCancelled(gestureDescription: GestureDescription?) {
          latch.countDown()
        }
      }, main)
      if (!accepted) {
        latch.countDown()
      }
    }
    latch.await(duration + 3000, TimeUnit.MILLISECONDS)
    return if (completed.get()) done() else failed()
  }

  private fun currentPackage(): String = rootInActiveWindow?.packageName?.toString() ?: lastPackage

  private fun appLabel(target: String): String = try {
    packageManager.getApplicationLabel(packageManager.getApplicationInfo(target, 0)).toString()
  } catch (_: Exception) {
    target
  }

  private fun short(value: String, limit: Int = 40) = if (value.length > limit) value.take(limit) + "…" else value

  private fun done() = JSONObject().put("result", "done")

  private fun failed() = JSONObject().put("result", "failed")

  companion object {
    private const val CONFIRM_TIMEOUT_MS = 60_000L
  }
}
