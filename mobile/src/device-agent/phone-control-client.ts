import { requireOptionalNativeModule } from 'expo-modules-core'
import * as Crypto from 'expo-crypto'
import * as SecureStore from 'expo-secure-store'

export type PhoneControlLogEntry = { time: number; action: string; target: string; result: string }
export type PhoneControlStatus = {
  enabled: boolean
  listening: boolean
  pending: boolean
  log: PhoneControlLogEntry[]
}
interface PhoneControlNative {
  isServiceEnabled(): boolean
  openAccessibilitySettings(): void
  setToken(token: string): boolean
  status(): PhoneControlStatus
}
export const phoneControlNative =
  requireOptionalNativeModule<PhoneControlNative>('OrcaPhoneControl')

const tokenKey = 'orchimera.phone-control.token.v1'
let tokenPromise: Promise<string> | null = null
export function phoneControlToken(): Promise<string> {
  tokenPromise ??= loadToken().catch((error: unknown) => {
    tokenPromise = null
    throw error
  })
  return tokenPromise
}
async function loadToken(): Promise<string> {
  const existing = await SecureStore.getItemAsync(tokenKey)
  if (existing) {
    return existing
  }
  const bytes = await Crypto.getRandomBytesAsync(32)
  const token = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  await SecureStore.setItemAsync(tokenKey, token)
  return token
}

const home = '/data/data/com.termux/files/home'
const scriptPath = `${home}/.local/share/orchimera/phone_mcp.py`
export function phoneToolInstallCommand(script: string, token: string): string {
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(token)) {
    throw new Error('invalid token')
  }
  return [
    'mkdir -p ~/.local/share/orchimera && chmod 700 ~/.local/share/orchimera',
    `(umask 077; cat > ${scriptPath} <<'ORCHIMERA_PHONE_MCP'\n${script}\nORCHIMERA_PHONE_MCP\n)`,
    `(umask 077; printf '%s\\n' '${token}' > ~/.local/share/orchimera/phone.token)`,
    'chmod 600 ~/.local/share/orchimera/phone.token',
    `if command -v claude >/dev/null; then claude mcp get phone >/dev/null 2>&1 || claude mcp add --scope user phone -- python ${scriptPath}; fi`,
    'mkdir -p ~/.codex && touch ~/.codex/config.toml',
    `grep -q '^\\[mcp_servers\\.phone\\]' ~/.codex/config.toml || printf '\\n[mcp_servers.phone]\\ncommand = "python"\\nargs = ["${scriptPath}"]\\ntool_timeout_sec = 120\\n' >> ~/.codex/config.toml`,
    "echo 'Orchimera: phone tools registered'"
  ].join('\n')
}
