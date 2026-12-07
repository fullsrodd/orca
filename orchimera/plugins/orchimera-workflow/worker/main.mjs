import { formatMergeCleanupPlan, planMergeCleanup } from './merge-cleanup-plan.mjs'
import { presentOpenCodexStatus, readOpenCodexStatus } from './opencodex-status.mjs'
import { createFirstPromptTracker } from './workspace-first-prompt.mjs'
import { workspaceCreateParams } from './workspace-create-params.mjs'
import { registerAutoLane } from './auto-lane.mjs'
import { runOrca } from './orca-cli.mjs'

const STATUS_REFRESH_MS = 60_000

export function createWorkflowActivation({ readStatus = readOpenCodexStatus, orcaCli = runOrca } = {}) {
  return async function activate(orca) {
    registerAutoLane(orca, orcaCli)
    const firstPrompt = createFirstPromptTracker()
    let latestStatus = null

    const refreshStatus = async () => {
      latestStatus = await readStatus()
      const presentation = presentOpenCodexStatus(latestStatus)
      await orca.host
        .call('statusBar.update', { id: 'opencodex-status', ...presentation })
        .catch((error) => orca.log(`statusBar.update failed: ${error.message}`))
      return presentation
    }

    orca.commands.register('orchimera-workflow.opencodexStatus', async () => {
      const presentation = await refreshStatus()
      return presentation.tooltip
    })

    orca.commands.register('orchimera-workflow.mergeCleanupPlan', async (args) => {
      const [context, listed, projects] = await Promise.all([
        orca.host.call('workspace.readContext', {}),
        orca.host.call('workspace.list', { includeStatus: true }),
        orca.host.call('project.list', {})
      ])
      const text = formatMergeCleanupPlan(
        planMergeCleanup(context, listed.workspaces ?? [], args, projects.projects ?? [])
      )
      // The palette drops a command's return value, so the plan is also shown as a notification.
      await orca.host
        .call('notifications.show', { title: 'マージして片付ける（計画）', body: text.slice(0, 1000) })
        .catch((error) => orca.log(`notifications.show failed: ${error.message}`))
      return text
    })

    orca.commands.register('orchimera-workflow.createWorkspace', async (args) => {
      const prepared = workspaceCreateParams(args)
      if (prepared.error) {
        return prepared.error
      }
      const created = await orca.host.call('workspace.create', prepared.params)
      return `${prepared.params.name} を作成しました。最初のメッセージ: ${
        prepared.usedNameAsPrompt ? '表示名を使用' : '明示されたpromptを保持'
      }（workspace: ${created.workspaceId}）`
    })

    orca.hooks.on('workspace.create.before', (event, next) => {
      firstPrompt.beforeCreate(event)
      return next(event)
    })

    orca.hooks.on('workspace.create.after', (event, next) => {
      firstPrompt.afterCreate(event)
      return next(event)
    })

    orca.hooks.on('agent.launch.before', (event, next) => {
      firstPrompt.beforeLaunch(event)
      return next(event)
    })

    orca.hooks.on('agent.prompt.before', (event, next) => {
      const mirrored = firstPrompt.beforePrompt(event)
      return mirrored === null ? next(event) : next({ ...event, prompt: mirrored })
    })

    await refreshStatus()
    const timer = setInterval(() => {
      void refreshStatus().catch((error) =>
        orca.log(`OpenCodex status refresh failed: ${error.message}`)
      )
    }, STATUS_REFRESH_MS)
    timer.unref()
    orca.log(`workflow started: OpenCodex ${latestStatus?.connection ?? 'unknown'}`)
    return () => clearInterval(timer)
  }
}

export default createWorkflowActivation()
