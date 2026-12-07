import type {
  MobileComputerRelayElement,
  MobileComputerRelayState,
  MobileComputerWindowcast
} from './mobile-computer-relay-operations'

export type MobileComputerRelayElementRow =
  | { kind: 'text'; key: string; text: string }
  | { kind: 'button'; key: string; ref: string; label: string; enabled: boolean }
  | { kind: 'toggle'; key: string; ref: string; label: string; checked: boolean; enabled: boolean }
  | {
      kind: 'field'
      key: string
      ref: string
      label: string
      value: string
      secure: boolean
      enabled: boolean
    }

/** Rows under one heading; the rows before the first heading have no title. */
export type MobileComputerRelayElementSection = {
  key: string
  title: string | null
  rows: MobileComputerRelayElementRow[]
}

/** What the phone shows for one handed-over app, decided without rendering. */
export type MobileComputerRelayView =
  | { kind: 'frame'; uri: string; aspect: number; secureFocus: boolean; elementsOnly: boolean }
  | {
      kind: 'elements'
      token: string
      windowTitle: string | null
      sections: MobileComputerRelayElementSection[]
      operable: boolean
      captureTrying: boolean
    }
  | { kind: 'placeholder'; title: string; body: string }

export const COMPUTER_RELAY_LOCKED_COPY = {
  elementsNote:
    'Mac はロック中です。ロックは解除せずに、アプリのボタンと入力欄をここから操作できます',
  frameNote: 'Mac はロック中です。ロックは解除せずに、ボタンと入力欄だけ操作できます',
  captureTrying: '映像が撮れたら、映像に切り替えます',
  unavailableTitle: 'このアプリはロック中は操作できません',
  unavailableBody: 'Mac の前で解除してください。解除すると、ここにまた映ります。'
} as const

/**
 * Headings become section titles. Row keys come from kind, label and position among equals, not
 * from `ref`, so a draft survives a refresh that issues new refs.
 */
export function computerRelayElementSections(
  elements: readonly MobileComputerRelayElement[]
): MobileComputerRelayElementSection[] {
  const sections: MobileComputerRelayElementSection[] = [{ key: 'top', title: null, rows: [] }]
  const seen = new Map<string, number>()
  const keyFor = (base: string): string => {
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    return `${base}#${count}`
  }
  for (const element of elements) {
    const label = element.label.trim()
    const current = sections.at(-1)
    if (!current) {
      continue
    }
    switch (element.kind) {
      case 'heading':
        if (label) {
          sections.push({ key: keyFor(`heading:${label}`), title: label, rows: [] })
        }
        break
      case 'button':
      case 'menu': {
        const name = label || '名前のないボタン'
        current.rows.push({
          kind: 'button',
          key: keyFor(`button:${name}`),
          ref: element.ref,
          label: name,
          enabled: element.enabled
        })
        break
      }
      case 'toggle': {
        const name = label || '名前のないチェック'
        current.rows.push({
          kind: 'toggle',
          key: keyFor(`toggle:${name}`),
          ref: element.ref,
          label: name,
          checked: element.checked === true,
          enabled: element.enabled
        })
        break
      }
      case 'field': {
        const name = label || '入力欄'
        const secure = element.secure === true
        current.rows.push({
          kind: 'field',
          key: keyFor(`field:${name}`),
          ref: element.ref,
          label: name,
          // Why: a host should never send it, but a password must not reach the screen either way.
          value: secure ? '' : (element.value ?? ''),
          secure,
          enabled: element.enabled
        })
        break
      }
      default:
        // Plain text and any kind this build does not know: shown, never pressed.
        if (label) {
          current.rows.push({ kind: 'text', key: keyFor(`text:${label}`), text: label })
        }
    }
  }
  return sections.filter((section) => section.title !== null || section.rows.length > 0)
}

export function computerRelayElementRowPressable(row: MobileComputerRelayElementRow): boolean {
  return (row.kind === 'button' || row.kind === 'toggle') && row.enabled
}

export function computerRelayView(cast: MobileComputerWindowcast | null): MobileComputerRelayView {
  if (!cast) {
    return { kind: 'placeholder', title: 'Mac につないでいます…', body: '' }
  }
  if (cast.kind === 'frame' && cast.jpeg && cast.width && cast.height) {
    return {
      kind: 'frame',
      uri: `data:image/jpeg;base64,${cast.jpeg}`,
      aspect: cast.width / cast.height,
      secureFocus: cast.secureFocus === true,
      elementsOnly: cast.elementsOnly === true
    }
  }
  if (cast.kind === 'elements' && cast.token) {
    const sections = computerRelayElementSections(cast.elements ?? [])
    const actionable = sections.some((section) =>
      section.rows.some((row) => row.kind !== 'text' && row.enabled)
    )
    return {
      kind: 'elements',
      token: cast.token,
      windowTitle: cast.windowTitle?.trim() || null,
      sections,
      operable: cast.operable ?? actionable,
      captureTrying: cast.capture === 'trying'
    }
  }
  switch (cast.kind) {
    case 'locked':
      // Only a host without the element list still answers this.
      return {
        kind: 'placeholder',
        title: 'Mac はロック中です',
        body: 'この Mac の Orchimera は古い版のため、ロック中は操作できません。Mac の前で解除してください。'
      }
    case 'systemDialog':
      return {
        kind: 'placeholder',
        title: 'Mac のシステムの確認が出ています',
        body: 'これは Mac の前でしか押せません。macOS が、スマホなど遠くからの操作を受け付けないためです。Mac で押したあと、ここで〈AIに戻す〉を押してください。'
      }
    case 'notCapturable':
      return {
        kind: 'placeholder',
        title: 'このウィンドウはスマホに映せません',
        body: 'アプリが画面の撮影を断っています。Mac の前で操作してください。'
      }
    case 'offscreen':
      return {
        kind: 'placeholder',
        title: 'Mac で最小化されています',
        body: 'Mac でウィンドウを開き直すと、ここに映ります。'
      }
    case 'noWindow':
      return {
        kind: 'placeholder',
        title: 'アプリのウィンドウがありません',
        body: 'アプリが閉じられたかもしれません。'
      }
    default:
      return {
        kind: 'placeholder',
        title: '映像が止まっています',
        body: '少し待つと、もう一度つなぎます。'
      }
  }
}

/** Input is offered only while the person holds the app (the host refuses it otherwise). */
export function computerRelayInputEnabled(
  state: MobileComputerRelayState | null | undefined,
  cast: MobileComputerWindowcast | null
): boolean {
  if (state?.phase !== 'paused' || cast?.kind !== 'frame') {
    return false
  }
  // While locked the host only takes taps and text it can route to a button or field.
  return state.macDisplay !== 'locked' || cast.elementsOnly === true
}

/** The element list is pressable on the same terms as the frame. */
export function computerRelayElementsEnabled(
  state: MobileComputerRelayState | null | undefined
): boolean {
  return state?.phase === 'paused'
}

/** Keys the host accepts; while locked only Return and Esc reach a button. */
export function computerRelayKeyAllowed(key: string, view: MobileComputerRelayView): boolean {
  return view.kind !== 'frame' || !view.elementsOnly || key === 'Return' || key === 'Escape'
}

/** What a refused input tells the person, by the host's reason. */
export function computerRelayRefusedNotice(reason: string | undefined): string {
  switch (reason) {
    case 'locked':
      return 'ロック中は、ボタンと入力欄の操作だけできます'
    case 'element_stale':
      return '画面が変わりました。もう一度押してください'
    case 'not_settable':
      return 'この欄には入れられません'
    case undefined:
    default:
      return 'Mac の前で操作されているため、この操作はスマホからできません'
  }
}

/** Maps a tap inside the shown image (letterboxed in its box) to fractions of the frame. */
export function computerRelayTapFraction(
  tap: { x: number; y: number },
  box: { width: number; height: number },
  aspect: number
): { fx: number; fy: number } | null {
  if (box.width <= 0 || box.height <= 0 || aspect <= 0) {
    return null
  }
  const imageWidth = Math.min(box.width, box.height * aspect)
  const imageHeight = imageWidth / aspect
  const left = (box.width - imageWidth) / 2
  const top = (box.height - imageHeight) / 2
  const fx = (tap.x - left) / imageWidth
  const fy = (tap.y - top) / imageHeight
  return fx < 0 || fx > 1 || fy < 0 || fy > 1 ? null : { fx, fy }
}

/** The input field's hint, so a disabled field says why. */
export function computerRelayInputHint(
  state: MobileComputerRelayState | null | undefined,
  cast: MobileComputerWindowcast | null
): string {
  if (state?.phase === 'paused' && cast?.kind === 'frame' && cast.elementsOnly) {
    return '先に映像の入力欄を押してください'
  }
  if (cast?.kind === 'locked' || state?.macDisplay === 'locked') {
    return 'ロック中は入力できません'
  }
  if (state?.phase !== 'paused') {
    return 'AIが操作中は見るだけです'
  }
  return cast?.kind === 'frame' ? '文字を入力' : 'いまは入力できません'
}
