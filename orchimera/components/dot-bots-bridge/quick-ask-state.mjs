export const QUICK_ASK_STATES = Object.freeze({
  hidden: 'hidden',
  ready: 'ready',
  sending: 'sending',
  sent: 'sent',
  error: 'error'
})

export class QuickAskState {
  constructor() {
    this.visible = false
    this.status = QUICK_ASK_STATES.hidden
    this.draft = ''
    this.error = null
  }

  toggle() {
    this.visible = !this.visible
    this.status = this.visible ? QUICK_ASK_STATES.ready : QUICK_ASK_STATES.hidden
    this.error = null
    return this.snapshot()
  }

  hide() {
    this.visible = false
    this.status = QUICK_ASK_STATES.hidden
    this.error = null
    return this.snapshot()
  }

  edit(text) {
    this.draft = String(text ?? '')
    if (this.visible && this.status !== QUICK_ASK_STATES.sending) this.status = QUICK_ASK_STATES.ready
    this.error = null
    return this.snapshot()
  }

  async submit(send) {
    const text = this.draft.trim()
    if (!text || this.status === QUICK_ASK_STATES.sending) {
      return { submitted: false, state: this.snapshot() }
    }
    this.status = QUICK_ASK_STATES.sending
    this.error = null
    try {
      const receipt = await send(text)
      this.draft = ''
      this.status = QUICK_ASK_STATES.sent
      return { submitted: true, receipt, state: this.snapshot() }
    } catch (error) {
      this.status = QUICK_ASK_STATES.error
      this.error = error instanceof Error ? error.message : String(error)
      return { submitted: true, error: this.error, state: this.snapshot() }
    }
  }

  snapshot() {
    return { visible: this.visible, status: this.status, draft: this.draft, error: this.error }
  }
}
