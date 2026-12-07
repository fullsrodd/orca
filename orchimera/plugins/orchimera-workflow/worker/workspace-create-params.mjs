function optionalText(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

export function workspaceCreateParams(args) {
  if (!args || typeof args !== 'object') {
    return { error: '引数を {"projectId":"…","name":"日本語名","agent":"claude"} の形で指定してください。' }
  }
  const projectId = optionalText(args.projectId)
  const name = optionalText(args.name)
  const agent = optionalText(args.agent)
  if (!projectId || !name || !agent) {
    return { error: 'projectId・name・agent は必須です。name は日本語の表示名をそのまま指定できます。' }
  }
  const explicitPrompt = optionalText(args.prompt)
  return {
    params: {
      projectId,
      name,
      agent,
      prompt: explicitPrompt ?? name,
      ...(optionalText(args.baseBranch) ? { baseBranch: optionalText(args.baseBranch) } : {}),
      open: args.open === true,
      ...(args.setup === 'skip' ? { setup: 'skip' } : {})
    },
    usedNameAsPrompt: explicitPrompt === undefined
  }
}
