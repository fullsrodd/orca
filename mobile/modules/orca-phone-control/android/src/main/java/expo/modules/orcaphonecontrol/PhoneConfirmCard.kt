package expo.modules.orcaphonecontrol

import android.content.Context
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView

// Main-thread only. TYPE_ACCESSIBILITY_OVERLAY needs no overlay permission for a bound service.
class PhoneConfirmCard(private val context: Context) {
  private val windowManager = context.getSystemService(WindowManager::class.java)
  private var view: View? = null

  fun show(title: String, message: String, ownerOnly: Boolean, onAnswer: (Boolean) -> Unit) {
    dismiss()
    var answered = false
    val answer: (Boolean) -> Unit = { approved ->
      if (!answered) {
        answered = true
        dismiss()
        onAnswer(approved)
      }
    }
    val card = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(20), dp(16), dp(20), dp(16))
      background = rounded(if (ownerOnly) 0xFF450A0A.toInt() else 0xFF1F2023.toInt(),
        if (ownerOnly) 0xFFEF4444.toInt() else 0xFF3B82F6.toInt())
    }
    card.addView(label(title, 13f, if (ownerOnly) 0xFFFCA5A5.toInt() else 0xFF9CA3AF.toInt(), true))
    card.addView(label(message, 17f, 0xFFFFFFFF.toInt(), false).apply { setPadding(0, dp(8), 0, dp(12)) })
    val row = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.END
    }
    if (ownerOnly) {
      row.addView(button("閉じる", 0xFF3F3F46.toInt()) { answer(false) })
    } else {
      row.addView(button("拒否", 0xFF3F3F46.toInt()) { answer(false) })
      row.addView(button("許可", 0xFF2563EB.toInt()) { answer(true) })
    }
    card.addView(row)
    val frame = FrameLayout(context).apply {
      setPadding(dp(12), 0, dp(12), dp(48))
      addView(card, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }
    val params = WindowManager.LayoutParams(
      WindowManager.LayoutParams.MATCH_PARENT,
      WindowManager.LayoutParams.WRAP_CONTENT,
      WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
      PixelFormat.TRANSLUCENT
    ).apply { gravity = Gravity.BOTTOM }
    windowManager.addView(frame, params)
    view = frame
  }

  fun dismiss() {
    view?.let { runCatching { windowManager.removeView(it) } }
    view = null
  }

  private fun label(text: String, size: Float, color: Int, bold: Boolean) = TextView(context).apply {
    this.text = text
    textSize = size
    setTextColor(color)
    if (bold) {
      setTypeface(typeface, Typeface.BOLD)
    }
  }

  private fun button(text: String, fill: Int, onPress: () -> Unit) = TextView(context).apply {
    this.text = text
    textSize = 16f
    setTextColor(0xFFFFFFFF.toInt())
    setTypeface(typeface, Typeface.BOLD)
    gravity = Gravity.CENTER
    minWidth = dp(96)
    setPadding(dp(18), dp(12), dp(18), dp(12))
    background = rounded(fill, fill)
    isClickable = true
    isFocusable = true
    contentDescription = text
    setOnClickListener { onPress() }
    layoutParams = LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
    ).apply { marginStart = dp(12) }
  }

  private fun rounded(fill: Int, stroke: Int) = GradientDrawable().apply {
    cornerRadius = dp(14).toFloat()
    setColor(fill)
    setStroke(dp(2), stroke)
  }

  private fun dp(value: Int): Int = (value * context.resources.displayMetrics.density).toInt()
}
