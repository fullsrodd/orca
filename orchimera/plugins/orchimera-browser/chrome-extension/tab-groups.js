/**
 * Portions adapted from microsoft/playwright packages/extension/src/tabGroupManager.ts
 * Copyright (c) Microsoft Corporation. Licensed under the Apache License, Version 2.0
 * (http://www.apache.org/licenses/LICENSE-2.0). Changed: one short-titled group per
 * workspace and window, with Claude in Chrome's status marks.
 */
import {
  PREFIX,
  PREFIX_PATTERN,
  isOrchimeraGroupTitle,
  orchimeraGroupColor,
  orchimeraGroupTitle,
  shortenedLegacyTitle
} from './constants.js'

let pendingGroupChanges = Promise.resolve()

// Group changes run one at a time, so two first tabs in a window do not make two groups.
function changeGroups(change) {
  const result = pendingGroupChanges.then(() => retryOnDrag(change))
  pendingGroupChanges = result.catch(() => {})
  return result
}

// Chrome refuses group changes while the person drags a tab.
async function retryOnDrag(action) {
  for (const delay of [100, 200, 400, 800]) {
    try {
      return await action()
    } catch (error) {
      if (!String(error?.message ?? error).includes('dragging')) {
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
  return action()
}

async function findGroup(windowId, title) {
  const groups = await chrome.tabGroups.query({ windowId })
  return groups.find((group) => group.title.replace(PREFIX_PATTERN, '') === title) ?? null
}

/** Renames groups an older extension titled "Orchimera · <name>" to the short form. */
export function shortenLegacyGroups() {
  return changeGroups(async () => {
    for (const group of await chrome.tabGroups.query({})) {
      const title = shortenedLegacyTitle(group.title ?? '')
      if (title) {
        await chrome.tabGroups.update(group.id, { title })
      }
    }
  }).catch(() => {})
}

export async function isInOrchimeraGroup(tab) {
  if (!tab || tab.groupId === undefined || tab.groupId < 0) {
    return false
  }
  try {
    return isOrchimeraGroupTitle((await chrome.tabGroups.get(tab.groupId)).title)
  } catch {
    return false
  }
}

/** Puts a tab into its workspace's group in its window, making the group when it is the first. */
export function addToOrchimeraGroup(tab, label) {
  return changeGroups(async () => {
    const title = orchimeraGroupTitle(label)
    const existing = await findGroup(tab.windowId, title)
    if (existing) {
      if (tab.groupId !== existing.id) {
        await chrome.tabs.group({ tabIds: [tab.id], groupId: existing.id })
      }
      return existing.id
    }
    const groupId = await chrome.tabs.group({
      tabIds: [tab.id],
      createProperties: { windowId: tab.windowId }
    })
    await chrome.tabGroups.update(groupId, {
      title,
      color: orchimeraGroupColor(title),
      collapsed: false
    })
    return groupId
  })
}

export function removeFromGroup(tabId) {
  return changeGroups(() => chrome.tabs.ungroup(tabId)).catch(() => {})
}

/** `working` / `waiting` / `done` / null, as the leading mark of the group's title. */
export function setGroupMark(groupId, mark) {
  return changeGroups(async () => {
    const group = await chrome.tabGroups.get(groupId)
    const title = (mark ? PREFIX[mark] : '') + group.title.replace(PREFIX_PATTERN, '')
    if (title !== group.title) {
      await chrome.tabGroups.update(groupId, { title })
    }
  }).catch(() => {})
}
