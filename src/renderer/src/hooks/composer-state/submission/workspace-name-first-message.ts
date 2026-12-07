/**
 * Orchimera: a typed workspace name doubles as the agent's first message when nothing else would
 * be sent, so naming a workspace "fix the invoice export" starts the agent on it. Empty when the
 * name is generated, no agent starts, a linked item already supplies the prompt, or one exists.
 */
export function workspaceNameAsFirstMessage(input: {
  workspaceName: string
  nameIsAutoManaged: boolean
  hasAgent: boolean
  hasLinkedWorkItem: boolean
  prompt: string
}): string {
  if (
    !input.hasAgent ||
    input.nameIsAutoManaged ||
    input.hasLinkedWorkItem ||
    input.prompt.trim()
  ) {
    return ''
  }
  return input.workspaceName.trim()
}
