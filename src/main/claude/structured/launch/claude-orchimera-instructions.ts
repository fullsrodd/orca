// Orchimera host extension: standing instructions every structured Claude chat gets, after any bot's own.

/** Default browser work to the user's own Chrome; Orca's built-in browser where a person may need to take over. */
export const CLAUDE_BROWSER_DEFAULT_PROMPT = `For browser tasks in Orca, use the user's own Chrome through Claude in Chrome (mcp__claude-in-chrome__*) by default, so their sign-ins and open tabs carry over.
Use the orca-browser tools (mcp__orca-browser__*), which drive Orca's built-in browser beside this conversation, when the user asks for the built-in browser, when Claude in Chrome is unavailable, and for purchases, uploads or submissions, changes to a production site, and work that needs a sign-in: there the user can take over from their phone with mcp__orca-browser__handoff.
Preserve all existing site permissions, approval prompts, and stop/cancel boundaries; never retry a paused or denied action through another connection.`

// Keep user-visible work updates useful without exposing English scratch commentary.
export const CLAUDE_JAPANESE_USER_VISIBLE_OUTPUT_PROMPT = `For every user-visible response, commentary update, and progress update, write concise Japanese. Do not emit English work headings or English intermediate summaries. Never expose private reasoning or raw chain-of-thought; use brief Japanese status updates only when a user-visible progress update is necessary.`

export const CLAUDE_ORCHIMERA_SYSTEM_PROMPT_APPEND = [
  CLAUDE_BROWSER_DEFAULT_PROMPT,
  CLAUDE_JAPANESE_USER_VISIBLE_OUTPUT_PROMPT
].join('\n\n')

type PresetSystemPrompt = { type: 'preset'; preset: 'claude_code'; append?: string }

/** Launch options with Orchimera's instructions after whatever system prompt they already append. */
export function withOrchimeraInstructions<Options extends { systemPrompt?: unknown }>(
  options: Options
): Options & { systemPrompt: PresetSystemPrompt } {
  const current = options.systemPrompt
  const existing =
    typeof current === 'object' &&
    current !== null &&
    'append' in current &&
    typeof current.append === 'string'
      ? current.append
      : ''
  return {
    ...options,
    systemPrompt: {
      type: 'preset',
      preset: 'claude_code',
      append: [existing, CLAUDE_ORCHIMERA_SYSTEM_PROMPT_APPEND].filter(Boolean).join('\n\n')
    }
  }
}
