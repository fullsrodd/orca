package expo.modules.orcaphonecontrol

import android.graphics.Rect
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject

object PhoneScreenReader {
  private const val MAX_NODES = 300
  private const val MAX_DEPTH = 40
  private const val MAX_TEXT = 160
  private const val MAX_CHARS = 150_000

  fun read(root: AccessibilityNodeInfo, ids: MutableMap<String, AccessibilityNodeInfo>): JSONObject {
    ids.clear()
    val nodes = JSONArray()
    var chars = 0
    var truncated = false
    val stack = ArrayDeque<Pair<AccessibilityNodeInfo, Int>>()
    stack.addLast(root to 0)
    while (stack.isNotEmpty()) {
      val (node, depth) = stack.removeLast()
      if (!node.isVisibleToUser) {
        continue
      }
      if (worthListing(node)) {
        if (ids.size >= MAX_NODES || chars >= MAX_CHARS) {
          truncated = true
          break
        }
        val id = "n${ids.size + 1}"
        ids[id] = node
        val entry = describe(id, node, depth)
        chars += entry.toString().length
        nodes.put(entry)
      }
      if (depth < MAX_DEPTH) {
        for (index in node.childCount - 1 downTo 0) {
          node.getChild(index)?.let { stack.addLast(it to depth + 1) }
        }
      }
    }
    return JSONObject()
      .put("package", root.packageName?.toString() ?: "")
      .put("nodes", nodes)
      .put("truncated", truncated)
  }

  fun label(node: AccessibilityNodeInfo): String {
    val own = clean(if (node.isPassword) null else node.text) ?: clean(node.contentDescription)
    if (own != null) {
      return own
    }
    val inner = subtreeTexts(node, 3).firstOrNull()
    if (inner != null) {
      return inner
    }
    return clean(node.hintText) ?: node.viewIdResourceName?.substringAfterLast('/') ?: shortClass(node)
  }

  fun subtreeTexts(node: AccessibilityNodeInfo, depth: Int): List<String> {
    val texts = mutableListOf<String>()
    collect(node, depth, texts)
    return texts
  }

  fun shortClass(node: AccessibilityNodeInfo): String =
    node.className?.toString()?.substringAfterLast('.') ?: "View"

  fun bounds(node: AccessibilityNodeInfo): Rect = Rect().also { node.getBoundsInScreen(it) }

  private fun collect(node: AccessibilityNodeInfo, depth: Int, into: MutableList<String>) {
    if (into.size >= 24) {
      return
    }
    if (!node.isPassword) {
      clean(node.text)?.let { into.add(it) }
    }
    clean(node.contentDescription)?.let { into.add(it) }
    node.viewIdResourceName?.substringAfterLast('/')?.let { into.add(it) }
    if (depth > 0) {
      for (index in 0 until node.childCount) {
        node.getChild(index)?.let { collect(it, depth - 1, into) }
      }
    }
  }

  private fun worthListing(node: AccessibilityNodeInfo): Boolean =
    node.isClickable || node.isEditable || node.isScrollable || node.isCheckable ||
      clean(node.text) != null || clean(node.contentDescription) != null

  private fun describe(id: String, node: AccessibilityNodeInfo, depth: Int): JSONObject {
    val rect = bounds(node)
    val entry = JSONObject()
      .put("id", id)
      .put("depth", depth)
      .put("class", shortClass(node))
      .put("bounds", JSONArray(listOf(rect.left, rect.top, rect.right, rect.bottom)))
    if (node.isPassword) {
      entry.put("password", true)
    } else {
      clean(node.text)?.let { entry.put("text", it) }
    }
    clean(node.contentDescription)?.let { entry.put("desc", it) }
    if (node.isEditable) {
      entry.put("editable", true)
      clean(node.hintText)?.let { entry.put("hint", it) }
    }
    if (node.isClickable) entry.put("clickable", true)
    if (node.isScrollable) entry.put("scrollable", true)
    if (node.isCheckable) entry.put("checked", node.isChecked)
    if (!node.isEnabled) entry.put("disabled", true)
    return entry
  }

  private fun clean(value: CharSequence?): String? =
    value?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.take(MAX_TEXT)
}
