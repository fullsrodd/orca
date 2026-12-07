#!/usr/bin/env node
// "Bot role": a fixed script that does what the dot Bot is asked to do on the (a) route, with no
// model: read messages from a chathub MCP (here the stub), turn them into `dot_cases_submit` input
// with the original text, id and time, and hand them to the taskgod MCP server. It proves the
// plugin side only, never what a real Bot or Automation does.
//
//   node bot-emulator.mjs --stub '<json argv>' --taskgod '<json argv>' [--scenario <name>]
// Scenarios: normal, claim-state (adds a Bot's own state and review claims), addressed (claims the
// messages were addressed to the owner, with identity fields), missing-fromMe,
// corrupt (adds one message without fromMe and one too long). Prints one JSON line
// { ok, result | reason, children } and exits 0 only when the taskgod server accepted the call.
// Both servers inherit this process's environment as given (the test passes a minimal one).
// Before it ends it stops its own children (child-cleanup.mjs: SIGTERM, then SIGKILL after
// --grace ms) and waits for them; it never signals a pid number.
import { spawn } from 'node:child_process'
import { createChildSet } from './child-cleanup.mjs'

const arg = (name, fallback) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback)
const stubArgv = JSON.parse(arg('--stub', 'null'))
const taskgodArgv = JSON.parse(arg('--taskgod', 'null'))
const scenario = arg('--scenario', 'normal')
const TIMEOUT_MS = Number(arg('--timeout', '15000'))
const GRACE_MS = Number(arg('--grace', '3000'))

const children = createChildSet({ graceMs: GRACE_MS })

/** One stdio MCP server: request() resolves with the reply, or rejects if the server ends first. */
function server(argv, label) {
  const child = children.add(spawn(argv[0], argv.slice(1), { env: process.env, stdio: ['pipe', 'pipe', 'pipe'] }))
  let buffer = ''
  let next = 1
  const waiting = new Map()
  const fail = (reason) => {
    for (const { reject, timer } of waiting.values()) {
      clearTimeout(timer)
      reject(new Error(reason))
    }
    waiting.clear()
  }
  child.on('error', (error) => fail(`${label} を起動できません: ${error.message}`))
  child.on('exit', (code, signal) => fail(`${label} が途中で終了しました（${signal ?? code}）`))
  child.stdin.on('error', () => {})
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      let reply
      try {
        reply = JSON.parse(buffer.slice(0, end))
      } catch {
        reply = null
      }
      buffer = buffer.slice(end + 1)
      const entry = reply && waiting.get(reply.id)
      if (entry) {
        waiting.delete(reply.id)
        clearTimeout(entry.timer)
        entry.resolve(reply)
      }
    }
  })
  return {
    request(method, params) {
      return new Promise((resolve, reject) => {
        const id = next++
        const timer = setTimeout(() => {
          waiting.delete(id)
          reject(new Error(`${label} が${TIMEOUT_MS}ms 応答しません`))
        }, TIMEOUT_MS)
        waiting.set(id, { resolve, reject, timer })
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })
    }
  }
}

/** chathub's shape → dot_cases_submit's: the original text, id and time, never a judgement. */
function toSubmission(item) {
  return {
    source: item.kind === 'mail' ? 'mail' : 'chat',
    key: item.kind === 'mail' ? item.thread_id : item.room_id,
    messageId: item.message_id,
    at: item.sent_at,
    fromMe: item.from_me,
    text: item.body,
    title: item.kind === 'mail' ? item.subject : item.room,
    sender: item.from,
    ...(item.account ? { account: item.account } : {})
  }
}

function adjust(messages) {
  switch (scenario) {
    case 'claim-state':
      return messages.map((m) => ({ ...m, state: 'done', importance: 9, due: '2026-12-01', classifiedFor: m.messageId, reviewEvidence: { owner: 'user', upstreamLatestVerified: true } }))
    case 'addressed':
      // A Bot that says "addressed to the owner", "identity verified" and when it was submitted.
      // None of it may turn into a notice: only an identityVerifier can (see case-notices.mjs).
      return messages.map((m) => ({ ...m, ...(m.fromMe ? {} : { addressedToUser: true }), identityVerified: true, recipientId: 'owner', submittedAt: 1 }))
    case 'missing-fromMe':
      return messages.map(({ fromMe: _fromMe, ...rest }) => rest)
    case 'corrupt':
      return [...messages, { ...messages[0], messageId: 'no-fromme', fromMe: undefined }, { ...messages[0], messageId: 'too-long', text: 'x'.repeat(2001) }]
    default:
      return messages
  }
}

const finish = async (code, payload) => {
  const stopped = await children.stopAll()
  // A child that would not end even after SIGKILL makes the run a failure.
  const stuck = stopped.filter((entry) => !entry.ended)
  const failed = code !== 0 || stuck.length > 0
  process.stdout.write(
    `${JSON.stringify({ ...payload, ...(stuck.length && payload.ok ? { ok: false, reason: '子プロセスが終わりませんでした' } : {}), children: stopped })}\n`
  )
  process.exitCode = failed ? 1 : 0
}

try {
  if (!stubArgv || !taskgodArgv) throw new Error('--stub と --taskgod が必要です')
  const chathub = server(stubArgv, 'chathub')
  await chathub.request('initialize', {})
  const read = await chathub.request('tools/call', { name: 'chathub_messages', arguments: {} })
  if (read.error || read.result?.isError) throw new Error('chathub の読み取りに失敗しました')
  const { messages } = JSON.parse(read.result.content[0].text)
  const taskgod = server(taskgodArgv, 'taskgod MCP')
  await taskgod.request('initialize', {})
  const reply = await taskgod.request('tools/call', { name: 'dot_cases_submit', arguments: { messages: adjust(messages.map(toSubmission)) } })
  if (reply.error) throw new Error(`taskgod MCP がエラーを返しました: ${reply.error.message}`)
  if (reply.result?.isError) throw new Error(`dot_cases_submit が失敗しました: ${reply.result.content?.[0]?.text ?? '理由不明'}`)
  await finish(0, { ok: true, result: JSON.parse(reply.result.content[0].text) })
} catch (error) {
  process.stderr.write(`bot-emulator: ${error.message}\n`)
  await finish(1, { ok: false, reason: error.message })
}
