// Usage: node orca-rpc.mjs <userData> <method> [paramsJSON]
import { callOrca } from './orca-rpc-client.mjs'
const [userData, method, params] = process.argv.slice(2)
console.log(JSON.stringify(await callOrca(userData, method, params ? JSON.parse(params) : {}), null, 1))
