// Each relayed tab's state: available / pausing / paused, the agent's handoff, and one command at a
// time (ported from Orchimera's browser-automation-control + chrome-relay-page-control/-queue).
// The extension only shows this state and reports the person's buttons and input.
import { BrowserError } from './protocol.mjs'

export const AGENT_RECENT_ACTIVITY_MS = 20_000
// The person stopped touching a handed-over page this long: the agent gets it back and looks.
export const PERSON_QUIET_MS = 10_000
const SAME_STEP_MS = 15 * 60_000
// The agent re-calls handoff right after `still_waiting`; past this gap nobody is waiting.
const WAIT_ENDED_GRACE_MS = 90_000

export class PageControl {
  constructor(service, options = {}) {
    this.service = service
    this.options = options
    this.pages = new Map()
    this.lastAgentActionAt = new Map()
    this.quietTimers = new Map()
    this.quietReleasedAt = new Map()
    this.tails = new Map()
    this.waiting = new Map()
    this.waits = new Map()
    this.endedTimers = new Map()
    this.ended = new Set()
    this.fadeTimers = new Map()
    service.subscribe({
      personInput: (id) => this.notePersonInput(id),
      personStop: (id) => void this.pause(id).catch(() => {}),
      personResume: (id) => {
        try {
          this.resume(id)
        } catch {
          // Still `pausing`: the extension keeps showing the wait until the action ends.
        }
      },
      // The infobar's Cancel is the person taking the tab back.
      debuggerDetached: (id, reason) => reason === 'canceled_by_user' && void this.pause(id).catch(() => {}),
      pageRemoved: (page) => this.forget(page.browserPageId)
    })
  }

  read(id, now = Date.now()) {
    const page = this.pages.get(id)
    const last = this.lastAgentActionAt.get(id)
    return {
      browserPageId: id,
      phase: page?.paused ? (page.active > 0 ? 'pausing' : 'paused') : 'available',
      ...(page?.paused && page.handoff ? { handoff: { ...page.handoff } } : {}),
      agentRecentlyActive: (page?.active ?? 0) > 0 || (last !== undefined && now - last < AGENT_RECENT_ACTIVITY_MS)
    }
  }

  assertAllowed(id) {
    const page = this.pages.get(id)
    if (!page?.paused) {
      return
    }
    if (page.handoff && !page.byPerson && page.active === 0) {
      // A handoff is the agent's own request: acting again takes the page back.
      this.resume(id)
      return
    }
    if (page.handoff) {
      throw new BrowserError(
        'browser_automation_paused',
        `This page is handed over to the user (${page.handoff.reason}). Call handoff on it to wait for them; do not switch pages to bypass the pause.`
      )
    }
    throw new BrowserError(
      'browser_automation_paused',
      'The user paused automation for this page. Wait for them to resume it; do not switch pages to bypass the pause.'
    )
  }

  /** Runs one agent action under the page's gate, after the actions queued before it. */
  run(id, execute) {
    this.assertAllowed(id)
    let cancelled = null
    let rejectEarly = null
    const entry = {
      cancel: (error) => {
        cancelled = error
        rejectEarly?.(error)
      }
    }
    const queued = this.waiting.get(id) ?? new Set()
    this.waiting.set(id, queued)
    queued.add(entry)
    const previous = this.tails.get(id) ?? Promise.resolve()
    const result = new Promise((resolve, reject) => {
      rejectEarly = reject
      void previous
        .catch(() => {})
        .then(async () => {
          queued.delete(entry)
          if (cancelled) {
            return
          }
          rejectEarly = null
          let release
          try {
            release = this.begin(id)
          } catch (error) {
            reject(error)
            return
          }
          try {
            resolve(await execute())
          } catch (error) {
            reject(error)
          } finally {
            release()
          }
        })
    })
    const tail = result.catch(() => {})
    this.tails.set(id, tail)
    void tail.then(() => {
      if (this.tails.get(id) === tail) {
        this.tails.delete(id)
        this.waiting.delete(id)
      }
    })
    return result
  }

  begin(id) {
    this.assertAllowed(id)
    const page = this.ensure(id)
    page.active += 1
    this.lastAgentActionAt.set(id, Date.now())
    this.agentBegan(id)
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      page.active -= 1
      this.lastAgentActionAt.set(id, Date.now())
      if (this.pages.get(id) !== page || page.active !== 0) {
        return
      }
      if (!page.paused) {
        this.pages.delete(id)
        return
      }
      this.publish(id)
      for (const waiter of page.waiters.splice(0)) {
        waiter.resolve(this.read(id))
      }
    }
  }

  pause(id) {
    const page = this.ensure(id)
    page.byPerson = true
    if (!page.paused) {
      page.paused = true
      this.publish(id)
    }
    this.cancelQueued(id)
    if (page.active === 0) {
      return Promise.resolve(this.read(id))
    }
    return new Promise((resolve, reject) => page.waiters.push({ resolve, reject }))
  }

  /** `created` is false when already handed over (or the same step again): no second alert. */
  handoff(id, reason, now = Date.now()) {
    const page = this.ensure(id)
    if (page.paused && page.handoff) {
      return { state: this.read(id), created: false }
    }
    page.paused = true
    page.handoff = { reason, requestedAt: now }
    this.publish(id)
    this.cancelQueued(id)
    const quietAt = this.quietReleasedAt.get(id)
    return { state: this.read(id), created: !(quietAt !== undefined && now - quietAt < SAME_STEP_MS) }
  }

  /** The person touched a handed-over page; once they go quiet the agent gets it back. */
  notePersonInput(id) {
    const page = this.pages.get(id)
    if (!page?.paused || !page.handoff || page.byPerson) {
      return
    }
    clearTimeout(this.quietTimers.get(id))
    const timer = setTimeout(() => {
      this.quietTimers.delete(id)
      if (this.pages.get(id) === page && page.handoff && !page.byPerson) {
        this.quietReleasedAt.set(id, Date.now())
        try {
          this.resume(id)
        } catch {
          // An action is still ending; the agent's next action takes the page back.
        }
      }
    }, this.options.personQuietMs ?? PERSON_QUIET_MS)
    timer.unref?.()
    this.quietTimers.set(id, timer)
  }

  /** `resumed` when handed back, `closed` when the tab goes, `still_waiting` after `timeoutMs`. */
  async waitForRelease(id, timeoutMs) {
    const page = this.pages.get(id)
    if (!page?.paused) {
      return 'resumed'
    }
    this.waits.set(id, (this.waits.get(id) ?? 0) + 1)
    this.clearWaitEnded(id)
    try {
      return await new Promise((resolve) => {
        const finish = (outcome) => {
          clearTimeout(timer)
          page.releaseWaiters.delete(finish)
          resolve(outcome)
        }
        const timer = setTimeout(() => finish('still_waiting'), timeoutMs)
        timer.unref?.()
        page.releaseWaiters.add(finish)
      })
    } finally {
      const left = (this.waits.get(id) ?? 1) - 1
      if (left > 0) {
        this.waits.set(id, left)
      } else {
        this.waits.delete(id)
        this.armWaitEnded(id)
      }
    }
  }

  resume(id) {
    const page = this.pages.get(id)
    if (page?.paused && page.active > 0) {
      throw new BrowserError('browser_automation_pausing', 'The current browser action has not finished yet.')
    }
    if (page?.paused) {
      const handoff = page.handoff
      page.paused = false
      page.byPerson = false
      page.handoff = undefined
      this.pages.delete(id)
      this.clearWaitEnded(id, false)
      this.publish(id)
      this.release(id, page, handoff, 'resumed')
    }
    return this.read(id)
  }

  forget(id) {
    const page = this.pages.get(id)
    this.pages.delete(id)
    this.lastAgentActionAt.delete(id)
    clearTimeout(this.quietTimers.get(id))
    this.quietTimers.delete(id)
    this.quietReleasedAt.delete(id)
    this.clearWaitEnded(id, false)
    const gone = new BrowserError('browser_tab_closed', 'The user took this tab back from the agent (closed it or removed it from the group).')
    for (const entry of this.waiting.get(id) ?? []) {
      entry.cancel(gone)
    }
    for (const waiter of page?.waiters ?? []) {
      waiter.reject(gone)
    }
    if (page) {
      this.release(id, page, page.paused ? page.handoff : undefined, 'closed')
    }
  }

  cancelQueued(id) {
    for (const entry of this.waiting.get(id) ?? []) {
      entry.cancel(
        new BrowserError('browser_automation_paused', 'The user paused this page. Queued actions were cancelled; wait for the user to resume.')
      )
    }
  }

  ensure(id) {
    let page = this.pages.get(id)
    if (!page) {
      page = { paused: false, byPerson: false, active: 0, waiters: [], releaseWaiters: new Set() }
      this.pages.set(id, page)
    }
    return page
  }

  release(id, page, handoff, outcome) {
    for (const waiter of [...page.releaseWaiters]) {
      waiter(outcome)
    }
    if (handoff) {
      try {
        this.options.onHandoffSettled?.(id, handoff, outcome)
      } catch {
        // Settling a notification must never undo the handback itself.
      }
    }
  }

  agentBegan(id) {
    this.publish(id)
    // The glow fades when the agent goes quiet, the same 20 s Claude in Chrome uses.
    clearTimeout(this.fadeTimers.get(id))
    const timer = setTimeout(() => {
      this.fadeTimers.delete(id)
      this.publish(id)
    }, AGENT_RECENT_ACTIVITY_MS + 100)
    timer.unref?.()
    this.fadeTimers.set(id, timer)
  }

  armWaitEnded(id) {
    const handoff = this.read(id).handoff
    if (!handoff) {
      return
    }
    const timer = setTimeout(() => {
      this.endedTimers.delete(id)
      const current = this.read(id)
      if (current.handoff?.requestedAt !== handoff.requestedAt || this.waits.has(id)) {
        return
      }
      this.ended.add(id)
      this.publish(id)
      try {
        // Only the agent stopped waiting: the page stays paused and handed over.
        this.options.onWaitEnded?.(id, { ...handoff })
      } catch {
        // A timer callback that throws would take the worker down.
      }
    }, this.options.waitEndedGraceMs ?? WAIT_ENDED_GRACE_MS)
    timer.unref?.()
    this.endedTimers.set(id, timer)
  }

  clearWaitEnded(id, republish = true) {
    clearTimeout(this.endedTimers.get(id))
    this.endedTimers.delete(id)
    if (this.ended.delete(id) && republish) {
      this.publish(id)
    }
  }

  publish(id) {
    const state = this.read(id)
    const waitEnded = this.ended.has(id)
    this.service.pushControl(id, {
      phase: state.phase,
      agentRecentlyActive: state.agentRecentlyActive === true,
      ...(state.handoff ? { handoff: state.handoff } : {}),
      ...(waitEnded ? { waitEnded } : {})
    })
    this.options.onChange?.(state)
  }
}
