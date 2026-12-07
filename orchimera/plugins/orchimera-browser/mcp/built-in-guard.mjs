// The stop before actions nobody can take back, for Orca's built-in browser (the `orca` CLI route).
// It reuses the Chrome route's IrreversibleGate and production-site marks unchanged; only the probe
// differs: the page is read through public CLI commands (`get --what url|text`, `eval`). Whatever
// cannot be read from the page stops the action instead of letting it through.
import { agentContext } from './agent-context.mjs'
import { IrreversibleGate, isEnterKey } from '../worker/chrome/guard.mjs'
import { createProductionSites } from '../worker/chrome/production-sites.mjs'
import { BrowserError } from '../worker/chrome/protocol.mjs'

const MIN_APPROVAL_LENGTH = 4
const isApproval = (approval) => typeof approval === 'string' && approval.trim().length >= MIN_APPROVAL_LENGTH

/** The marks of the profile this agent runs in, read lazily; no explicit profile marks every site. */
export function lazyProductionSites(make = () => createProductionSites({ env: { ORCA_USER_DATA_PATH: agentContext().ORCA_USER_DATA_PATH } })) {
  let service = null
  const get = () => {
    if (!service) {
      service = make()
      service.start()
    }
    return service
  }
  const sites = () => get().sites()
  sites.unsafe = () => get().sites.unsafe?.() === true
  return sites
}

/**
 * `refs` from `orca snapshot --json` ([{ ref, role, name }]), else parsed from the snapshot text.
 * A ref without a name is left out, so the gate reads the element's text from the page instead of
 * judging an empty label (and, with no role to go on, also checks for a payment form).
 */
export function refsFromSnapshot(result) {
  const refs = {}
  const keep = (key, role, name) => {
    if (/^e\d+$/.test(key) && name.trim() !== '') {
      refs[key] = { role, name }
    }
  }
  if (Array.isArray(result?.refs)) {
    for (const entry of result.refs) {
      const key = typeof entry?.ref === 'string' ? entry.ref.replace(/^@/, '') : ''
      keep(key, String(entry?.role ?? ''), typeof entry?.name === 'string' ? entry.name : '')
    }
    return refs
  }
  for (const line of String(result?.snapshot ?? '').split('\n')) {
    const match = /^\s*-\s*([\w-]+)(?:\s+"((?:[^"\\]|\\.)*)")?.*\[ref=@?(e\d+)\]/.exec(line)
    if (match) {
      keep(match[3], match[1], (match[2] ?? '').replace(/\\"/g, '"'))
    }
  }
  return refs
}

/** A `get` result as a string: the CLI may return the bare value or an object holding it. */
function stringOf(result, fields) {
  if (typeof result === 'string') {
    return result
  }
  for (const field of fields) {
    if (result && typeof result === 'object' && typeof result[field] === 'string') {
      return result[field]
    }
  }
  throw new Error('unexpected get result')
}

/** `eval` returns `{ result: string }`: primitives as String(value), objects as JSON. */
function decodeEval(result) {
  const value = result && typeof result === 'object' ? result.result : result
  if (typeof value !== 'string') {
    throw new Error('unexpected eval result')
  }
  if (value === 'true') return true
  if (value === 'false') return false
  if (value === 'null' || value === 'undefined') return null
  return value
}

function undecided(element, what, approval) {
  if (isApproval(approval)) {
    return `本人の承認で実行しました（中身を確かめられない操作: 「${element}」）: ${approval.trim()}`
  }
  throw new BrowserError(
    'browser_confirmation_required',
    `ページから${what}を確かめられなかったため、取り消せない操作（支払い・削除・公開・送信など）かもしれないとして止めました（「${element}」）。本人の承認がなければ handoff で本人に押してもらってください。依頼の原文で本人がこの操作と範囲を承認済みなら、approval に本人の原文の引用と範囲（仕様・金額・宛先）を1行で入れて呼び直してください。`
  )
}

/**
 * run(args, timeoutMs) is the `orca` CLI call (runOrca). Every check takes the page's CLI target
 * (`--worktree …`, `--page …`) and returns a notice line, null to go ahead, or throws
 * BrowserError('browser_confirmation_required') like the Chrome route.
 */
export function createBuiltInGuard({ run, productionSites = lazyProductionSites(), onApproved } = {}) {
  const gate = new IrreversibleGate(productionSites, onApproved)
  const alwaysProduction = Object.assign(() => [], { unsafe: () => true })
  /** The last address seen per page, for judging a dialog while the page cannot be read. */
  const lastUrl = new Map()
  /**
   * A dialog the page shows (built-in-dialog.mjs) is reported as itself, not as an unreadable page;
   * a cancelled request (tools.mjs) stops the check, so the action after it is never sent.
   */
  const rethrowDialog = (error) => {
    if (error?.dialog || error?.code === 'request_cancelled') throw error
  }

  const readUrl = async (id, target) => {
    try {
      const url = stringOf(await run(['get', '--what', 'url', ...target]), ['url', 'value', 'result'])
      lastUrl.set(id, url)
      return url
    } catch (error) {
      rethrowDialog(error)
      return null
    }
  }

  /** A view of the gate for one check: an unreadable address counts as a production site. */
  const gateFor = (url) => {
    if (url !== null) {
      return gate
    }
    const view = Object.create(gate)
    view.productionSites = alwaysProduction
    return view
  }

  const probeFor = (url, target, failures, label) => ({
    url: () => url ?? '',
    selectorText: async () => label,
    evaluate: async (expression) => {
      try {
        return decodeEval(await run(['eval', '--expression', expression, ...target]))
      } catch (error) {
        failures.push(error?.dialog || error?.code === 'request_cancelled' ? error : 'ページの中身')
        throw error
      }
    }
  })
  /** The gate swallows probe errors; a dialog among them is raised after it decided nothing. */
  const raiseDialog = (failures) => {
    for (const failure of failures) rethrowDialog(failure)
  }

  return {
    rememberSnapshot(id, result) {
      if (typeof result?.url === 'string' && result.url) lastUrl.set(id, result.url)
      gate.rememberSnapshot(id, refsFromSnapshot(result), String(result?.snapshot ?? ''), result?.url ?? '')
    },

    forget(id) {
      gate.forget(id)
      lastUrl.delete(id)
    },

    /** Records where a page is after goto/back/snapshot. */
    rememberUrl(id, url) {
      if (typeof url === 'string' && url) lastUrl.set(id, url)
    },

    /** Production for dialogs: untrusted marks or an unknown address count as production. */
    isProduction(id) {
      const url = lastUrl.get(id)
      return url ? gate.isProduction(url) : true
    },

    async checkClick(id, element, target, approval) {
      const url = await readUrl(id, target)
      const failures = []
      const key = String(element).replace(/^@/, '')
      const known = /^e\d+$/.test(key) && gate.refs.get(id)?.[key] !== undefined
      let label = ''
      if (!known) {
        try {
          label = stringOf(await run(['get', '--what', 'text', '--element', element, ...target]), ['text', 'value', 'result'])
        } catch (error) {
          rethrowDialog(error)
          failures.push('押す対象の文言')
        }
      }
      const note = await gateFor(url).checkClick(id, element, probeFor(url, target, failures, label), approval)
      if (note || failures.length === 0) {
        return note
      }
      raiseDialog(failures)
      return undecided(element, failures[0], approval)
    },

    /** Enter in any spelling (isEnterKey), and `type` text with a line break, which may press it. */
    async checkEnter(id, key, target, approval) {
      if (!isEnterKey(key)) {
        return null
      }
      const url = await readUrl(id, target)
      const failures = []
      const note = await gateFor(url).checkEnter(id, key, probeFor(url, target, failures, ''), approval)
      if (note || failures.length === 0) {
        return note
      }
      raiseDialog(failures)
      return undecided(String(key), 'フォームの送信ボタンの文言', approval)
    },

    checkNavigation(id, url, approval) {
      return gate.checkNavigation(id, url, approval)
    }
  }
}
