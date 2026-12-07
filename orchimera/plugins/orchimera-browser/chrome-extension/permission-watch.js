// Put into the page's own world of Orchimera tabs only, through the tab's debugger: notes when
// the page asks Chrome for a site permission whose prompt the person has to answer (design.md
// 4節). It never changes the answer; the page's call goes through untouched. The overlay forwards
// the note to the service worker.
export const PERMISSION_EVENT = '__orca_site_permission'

const watch = () => {
  if (window.__orcaPermissionWatch) {
    return
  }
  window.__orcaPermissionWatch = true
  const EVENT = '__orca_site_permission'
  const tell = (permission) =>
    document.dispatchEvent(new CustomEvent(EVENT, { detail: permission }))
  // Only a prompt the person must answer; granted or denied ones pass silently.
  const tellIfPrompt = (name, permission = name) => {
    try {
      void navigator.permissions
        .query({ name })
        .then((status) => status.state === 'prompt' && tell(permission))
        .catch(() => tell(permission))
    } catch {
      tell(permission)
    }
  }
  const wrap = (owner, key, before) => {
    const original = owner?.[key]
    if (typeof original !== 'function') {
      return
    }
    owner[key] = function (...args) {
      try {
        before(args)
      } catch {
        // Never break the page's own call.
      }
      return original.apply(this, args)
    }
  }
  if (typeof Notification !== 'undefined') {
    wrap(Notification, 'requestPermission', () => {
      if (Notification.permission === 'default') {
        tell('notifications')
      }
    })
  }
  const geo = typeof Geolocation !== 'undefined' ? Geolocation.prototype : null
  wrap(geo, 'getCurrentPosition', () => tellIfPrompt('geolocation'))
  wrap(geo, 'watchPosition', () => tellIfPrompt('geolocation'))
  const media = typeof MediaDevices !== 'undefined' ? MediaDevices.prototype : null
  wrap(media, 'getUserMedia', ([constraints]) => {
    if (constraints?.video) {
      tellIfPrompt('camera')
    }
    if (constraints?.audio) {
      tellIfPrompt('microphone')
    }
  })
  const clipboard = typeof Clipboard !== 'undefined' ? Clipboard.prototype : null
  wrap(clipboard, 'read', () => tellIfPrompt('clipboard-read', 'clipboard'))
  wrap(clipboard, 'readText', () => tellIfPrompt('clipboard-read', 'clipboard'))
  wrap(navigator, 'requestMIDIAccess', () => tellIfPrompt('midi'))
}

export const PERMISSION_WATCH_SOURCE = `(${watch.toString()})()`
