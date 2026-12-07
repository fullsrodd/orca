#!/usr/bin/env node
import { OrcaRuntimeClient } from './orca-runtime-client.mjs'

const args = process.argv.slice(2)
const valueAfter = (flag) => {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : undefined
}

if (args.includes('--help')) {
  console.log('Usage: node quick-ask-rpc.mjs --text <question> [--bot dot]')
  process.exit(0)
}

if (process.platform !== 'darwin' && !process.env.ORCHIMERA_DOT_ALLOW_UNSUPPORTED) {
  console.error('dot quick ask is supported on macOS only.')
  process.exit(2)
}

const text = valueAfter('--text') ?? ''
const botName = valueAfter('--bot') ?? 'dot'
const client = new OrcaRuntimeClient()

try {
  const body = text.trim()
  if (!body) {
    console.log(JSON.stringify({ ok: true, result: { sent: false, reason: 'empty' } }))
  } else {
    const bot = await client.findBot(botName)
    const sessionId = await client.homeChat(bot)
    console.log(JSON.stringify({ ok: true, result: await client.send(sessionId, body) }))
  }
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: { message: error instanceof Error ? error.message : String(error) } }))
  process.exitCode = 1
}
