// Stopping only the processes we started, judged by their ChildProcess objects, never by pid
// numbers (a pid can be reused by an unrelated process, and kill(pid, 0) cannot tell). A child
// already ended ('exit' seen, or exitCode/signalCode set) gets no signal at all. A running one gets
// SIGTERM through its own ChildProcess.kill, then SIGKILL if it has not ended after the grace time;
// the timer is cleared as soon as it ends. Stopping the same child twice sends nothing more.
// (The repo had no shared child manager; this follows the plain child.kill() / 'exit' style of
// tests/orchimera-browser/socket-owner.test.mjs and tests/orchimera-taskgod/cases-submit.test.mjs.)

/**
 * options: graceMs (SIGTERM → SIGKILL, default 3000), killWaitMs (how long to wait after SIGKILL,
 * default 2000). Returns { add(child), stop(child), stopAll(), report(), size }.
 */
export function createChildSet({ graceMs = 3000, killWaitMs = 2000 } = {}) {
  const states = new Map()

  function add(child) {
    if (states.has(child)) return child
    const state = { ended: false, signals: [], stopping: null }
    state.endedPromise = new Promise((resolve) => {
      const done = () => {
        state.ended = true
        resolve()
      }
      child.once('exit', done)
      child.once('close', done)
      // A child that failed to start never runs: it counts as ended once 'error' says so.
      child.once('error', () => {
        if (child.pid === undefined) done()
      })
    })
    states.set(child, state)
    return child
  }

  const hasEnded = (child, state) => state.ended || child.exitCode !== null || child.signalCode !== null

  /** Ends one of our children; resolves { pid, ended, signals }. Idempotent. */
  function stop(child) {
    const state = states.get(child)
    if (!state) throw new Error('not a child of this set')
    if (state.stopping) return state.stopping
    state.stopping = (async () => {
      if (child.pid === undefined) {
        // Not started (yet): no pid, so nothing to signal. kill() here would become kill(0, …) and
        // reach our whole process group. Wait, bounded, for its 'error' (or 'exit') instead.
        if (!hasEnded(child, state)) {
          let wait
          await Promise.race([state.endedPromise, new Promise((resolve) => (wait = setTimeout(resolve, graceMs + killWaitMs)))])
          clearTimeout(wait)
        }
      } else if (!hasEnded(child, state)) {
        const send = (signal) => {
          if (hasEnded(child, state) || child.pid === undefined) return
          state.signals.push(signal)
          child.kill(signal)
        }
        send('SIGTERM')
        let timer
        const forced = new Promise((resolve) => {
          timer = setTimeout(() => {
            send('SIGKILL')
            resolve()
          }, graceMs)
        })
        await Promise.race([state.endedPromise, forced])
        clearTimeout(timer)
        if (!hasEnded(child, state)) {
          let wait
          await Promise.race([state.endedPromise, new Promise((resolve) => (wait = setTimeout(resolve, killWaitMs)))])
          clearTimeout(wait)
        }
      }
      return { pid: child.pid, ended: hasEnded(child, state), signals: [...state.signals] }
    })()
    return state.stopping
  }

  return {
    add,
    stop,
    stopAll: () => Promise.all([...states.keys()].map(stop)),
    /** Each child: pid, whether it has ended, the signals sent to it. */
    report: () => [...states].map(([child, state]) => ({ pid: child.pid, ended: hasEnded(child, state), signals: [...state.signals] })),
    get size() {
      return states.size
    }
  }
}
