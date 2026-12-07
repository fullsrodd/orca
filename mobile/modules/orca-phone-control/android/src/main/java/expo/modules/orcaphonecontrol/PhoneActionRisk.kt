package expo.modules.orcaphonecontrol

import android.view.accessibility.AccessibilityNodeInfo

// Sending, buying, paying, deleting, posting and transferring stay with the owner even when approved.
object PhoneActionRisk {
  private val japanese = listOf(
    "送信", "送る", "購入", "買う", "支払", "決済", "削除", "消去", "投稿", "送金", "振込", "振り込",
    "注文", "購読", "契約", "公開", "ポスト"
  )
  private val english = Regex(
    "\\b(send|buy|pay|payment|purchase|checkout|delete|remove|erase|post|publish|tweet|transfer|order|subscribe)\\b",
    RegexOption.IGNORE_CASE
  )
  private val camelBoundary = Regex("([a-z])([A-Z])")

  fun matches(texts: List<String>): Boolean = texts.any { raw ->
    val text = camelBoundary.replace(raw, "$1 $2").replace('_', ' ').replace('-', ' ')
    japanese.any { text.contains(it) } || english.containsMatchIn(text)
  }

  fun surroundings(node: AccessibilityNodeInfo): List<String> {
    val texts = PhoneScreenReader.subtreeTexts(node, 3).toMutableList()
    val clickable = clickableAncestor(node)
    if (clickable != null && clickable != node) {
      texts += PhoneScreenReader.subtreeTexts(clickable, 3)
    }
    // An icon-only control is named by its neighbours, e.g. a paper-plane next to "送信".
    if (texts.isEmpty()) {
      node.parent?.let { texts += PhoneScreenReader.subtreeTexts(it, 2) }
    }
    return texts
  }

  fun clickableAncestor(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
    var current: AccessibilityNodeInfo? = node
    var hops = 0
    while (current != null && hops < 8) {
      if (current.isClickable) {
        return current
      }
      current = current.parent
      hops += 1
    }
    return null
  }
}
