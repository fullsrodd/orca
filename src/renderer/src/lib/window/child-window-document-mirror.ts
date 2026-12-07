/**
 * Keeps a same-origin child window's document looking like the main renderer:
 * stylesheets in <head> and the <html> attributes that carry theme class, lang,
 * and CSS variables (font, zoom factor). Follows later changes such as lazily
 * loaded chunk CSS, Vite HMR style updates, and theme switches.
 */
export function mirrorDocumentAppearance(source: Document, target: Document): () => void {
  const sourceWindow = source.defaultView
  if (!sourceWindow) {
    return () => {}
  }
  const clones = new Map<Element, Element>()

  const cloneStyleElement = (element: Element): Element | null => {
    if (element instanceof sourceWindow.HTMLStyleElement) {
      const clone = target.createElement('style')
      copyAttributes(element, clone)
      clone.textContent = element.textContent
      return clone
    }
    if (
      element instanceof sourceWindow.HTMLLinkElement &&
      element.rel.split(/\s+/).includes('stylesheet')
    ) {
      const clone = target.createElement('link')
      copyAttributes(element, clone)
      // Why: the child is about:blank, so a relative href must be made absolute.
      clone.href = element.href
      return clone
    }
    return null
  }

  const addClone = (node: Node): void => {
    if (!(node instanceof sourceWindow.Element) || clones.has(node)) {
      return
    }
    const clone = cloneStyleElement(node)
    if (clone) {
      clones.set(node, clone)
      target.head.appendChild(clone)
    }
  }

  const removeClone = (node: Node): void => {
    if (!(node instanceof sourceWindow.Element)) {
      return
    }
    clones.get(node)?.remove()
    clones.delete(node)
  }

  const syncStyleText = (node: Node | null): void => {
    const owner = node instanceof sourceWindow.Element ? node : node?.parentElement
    const clone = owner ? clones.get(owner) : undefined
    if (owner && clone && owner.tagName === 'STYLE') {
      clone.textContent = owner.textContent
    }
  }

  const syncRootAttributes = (): void => {
    copyAttributes(source.documentElement, target.documentElement, {
      removeMissing: true
    })
  }

  for (const node of Array.from(source.head.children)) {
    addClone(node)
  }
  syncRootAttributes()

  const headObserver = new sourceWindow.MutationObserver((records) => {
    for (const record of records) {
      if (record.target === source.head && record.type === 'childList') {
        record.addedNodes.forEach(addClone)
        record.removedNodes.forEach(removeClone)
        continue
      }
      syncStyleText(record.target)
    }
  })
  headObserver.observe(source.head, {
    childList: true,
    subtree: true,
    characterData: true
  })
  const rootObserver = new sourceWindow.MutationObserver(syncRootAttributes)
  rootObserver.observe(source.documentElement, { attributes: true })

  return () => {
    headObserver.disconnect()
    rootObserver.disconnect()
  }
}

function copyAttributes(
  from: Element,
  to: Element,
  options: { removeMissing?: boolean } = {}
): void {
  if (options.removeMissing) {
    for (const name of to.getAttributeNames()) {
      if (!from.hasAttribute(name)) {
        to.removeAttribute(name)
      }
    }
  }
  for (const name of from.getAttributeNames()) {
    const value = from.getAttribute(name)
    if (value !== null && to.getAttribute(name) !== value) {
      to.setAttribute(name, value)
    }
  }
}
