// Evaluates one expression in an Orca renderer over CDP and prints the result. Usage: node cdp-eval.mjs <port> <expression>
const [port, expression] = process.argv.slice(2)
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = targets.find((t) => t.type === 'page' && t.url.includes('index.html')) ?? targets.find((t) => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve) => ws.addEventListener('open', resolve))
ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
const reply = await new Promise((resolve) => ws.addEventListener('message', (event) => resolve(JSON.parse(event.data))))
ws.close()
const result = reply.result
if (result?.exceptionDetails) {
  console.error(JSON.stringify(result.exceptionDetails).slice(0, 2000))
  process.exit(1)
}
console.log(JSON.stringify(result?.result?.value ?? result, null, 1))
