// dot is a pure Bot now: the Hub's dot button opens its Home through the Bots link router, on the
// first connected computer that lists a bot named "dot" (Chat, Items, Automations and Settings live there).
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { hostBotsKey, readHostBots } from '../bots/host-bots-read'
import { publishBotLink } from '../bots/pending-bot-link'

export const DOT_BOT_NAME = 'dot'

export async function openDotBot(
  clients: readonly { hostId: string; client: RpcClient; state: string }[]
): Promise<'opened' | 'not-found'> {
  for (const entry of clients.filter((candidate) => candidate.state === 'connected')) {
    const read = await readHostBots(entry.client, hostBotsKey(entry.hostId))
    const dot =
      read.kind === 'bots'
        ? read.bots.find((bot) => bot.name.trim().toLowerCase() === DOT_BOT_NAME)
        : undefined
    if (dot) {
      publishBotLink({ kind: 'bot', botId: dot.id })
      return 'opened'
    }
  }
  return 'not-found'
}
