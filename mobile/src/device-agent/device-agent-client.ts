import * as z from 'zod'
import { requireOptionalNativeModule } from 'expo-modules-core'
import * as Crypto from 'expo-crypto'
import * as SecureStore from 'expo-secure-store'

interface DeviceAgentNative {
  setupScript(): Promise<string>
  asset(name: string): Promise<string>
  runInTermux(label: string, script: string): Promise<boolean>
  deviceInfo(): {
    manufacturer: string
    model: string
    android: string
    sdk: number
    abis: string[]
  }
  launch(token: string): Promise<boolean>
  request(token: string, operation: string, body: string): Promise<string>
  openOwnerSettings(): void
  openDeviceSettings(): void
}
export const deviceAgentNative = requireOptionalNativeModule<DeviceAgentNative>('OrcaDeviceAgent')
const tokenKey = 'orchimera.device-agent.pairing.v1'
let tokenPromise: Promise<string> | null = null
export function pairingToken(): Promise<string> {
  tokenPromise ??= loadPairingToken().catch((error: unknown) => {
    tokenPromise = null
    throw error
  })
  return tokenPromise
}
async function loadPairingToken(): Promise<string> {
  const existing = await SecureStore.getItemAsync(tokenKey)
  if (existing) {
    return existing
  }
  const bytes = await Crypto.getRandomBytesAsync(32)
  const token = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  await SecureStore.setItemAsync(tokenKey, token)
  return token
}
const snapshotSchema = z.object({
  generation: z.string(),
  status: z.enum(['ready', 'live', 'exited', 'unverifiable']),
  mode: z.enum(['local', 'cloud']).nullable(),
  sessionProvider: z.object({ endpoint: z.string(), model: z.string() }).nullable(),
  provider: z.object({ endpoint: z.string(), model: z.string() }).nullable(),
  exitCode: z.number().nullable(),
  output: z.string().max(65536),
  scope: z.string(),
  device: z.object({ os: z.string(), release: z.string(), architecture: z.string() }),
  audit: z.array(
    z.object({ time: z.number(), action: z.string(), target: z.string(), result: z.string() })
  )
})
export type Snapshot = z.infer<typeof snapshotSchema>
export const planSchema = z.object({
  ticket: z.string(),
  scope: z.string(),
  plan: z.object({
    action: z.enum(['list', 'read', 'move', 'import']),
    source: z.string().optional(),
    target: z.string().optional()
  })
})
/** A JSON body for one device-agent operation. */
export type DeviceAgentRequestBody = Readonly<Record<string, unknown>>

export async function deviceRequest(
  operation: string,
  body: DeviceAgentRequestBody = {}
): Promise<unknown> {
  if (!deviceAgentNative) {
    throw new Error('Androidアプリが必要です')
  }
  return JSON.parse(
    await deviceAgentNative.request(await pairingToken(), operation, JSON.stringify(body))
  )
}
export function parseSnapshot(value: unknown): Snapshot {
  return snapshotSchema.parse(value)
}
