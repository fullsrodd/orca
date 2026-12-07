// What the person sees on an Orchimera tab: the glow, the stop button, the floating tag and the
// agent's cursor. Values follow docs/design/chrome-relay/claude-in-chrome-ux.md 3–4 and mock.html.
;(() => {
  if (window.__orcaOverlay) {
    return
  }
  window.__orcaOverlay = true

  const GLOW = '217, 119, 87' // #D97757
  const TAG = '198, 97, 63' // #C6613F
  const STOP_ICON =
    '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="5.5" y="5.5" width="5" height="5" rx="1" fill="currentColor"/></svg>'
  const MARK =
    '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5" fill="#D97757"/></svg>'
  const OPEN_ICON =
    '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5H3.5v9h9V10M9 3.5h3.5V7M12.5 3.5L7 9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  const CLOSE_ICON =
    '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7m0-7l-7 7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>'
  const CURSOR =
    '<svg width="20" height="26" viewBox="0 0 20 26" aria-hidden="true"><path d="M2 2l0 19 5-5 4 8 3-1.5-4-8 7 0z" fill="#FAF9F5" stroke="#D97757" stroke-width="3" stroke-linejoin="round"/></svg>'

  const host = document.createElement('orca-relay-overlay')
  // Why: the agent reads the page's accessibility tree and Tab order; it found and pressed
  // "AIを止める" itself (Bubble, 11/20). Keep every overlay control out of both.
  host.setAttribute('aria-hidden', 'true')
  const root = host.attachShadow({ mode: 'closed' })
  root.innerHTML = `<style>
    :host { all: initial !important; display: contents !important; }
    * { box-sizing: border-box; }
    #glow { position: fixed; inset: 0; pointer-events: none; z-index: 2147483646; opacity: 0;
      transition: opacity 0.3s ease-in-out; }
    #glow.on { opacity: 1; }
    #glow-inner { position: absolute; inset: 0; animation: orca-pulse 2s ease-in-out infinite;
      box-shadow: inset 0 0 15px rgba(${GLOW}, 0.7), inset 0 0 25px rgba(${GLOW}, 0.5), inset 0 0 35px rgba(${GLOW}, 0.2); }
    @keyframes orca-pulse { 0%, 100% { opacity: 0.6; } 50% { opacity: 1; } }
    #stop { position: fixed; bottom: 16px; left: 50%; z-index: 2147483647;
      transform: translateX(-50%) translateY(100px); opacity: 0; pointer-events: none;
      transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
      display: flex; align-items: center; gap: 12px; padding: 12px 16px; white-space: nowrap;
      background: #FAF9F5; color: #141413; border: 0.5px solid rgba(31, 30, 29, 0.4); border-radius: 12px;
      font: 600 14px/20px system-ui, -apple-system, "Hiragino Sans", sans-serif; cursor: pointer;
      box-shadow: 0 40px 80px rgba(${GLOW}, 0.24), 0 4px 14px rgba(${GLOW}, 0.24); }
    #stop.on { transform: translateX(-50%) translateY(0); opacity: 1; pointer-events: auto; }
    #stop:hover { background: #F5F4F0; }
    #tag { position: fixed; left: 50%; top: 20px; transform: translateX(-50%); z-index: 2147483647;
      width: min(560px, calc(100% - 32px)); display: none; grid-template-columns: auto 1fr auto;
      gap: 1px 10px; align-items: center; padding: 10px 10px 10px 14px; border-radius: 14px;
      background: rgb(${TAG}); color: #fff; filter: drop-shadow(0 2px 5px rgba(0, 0, 0, 0.22));
      font: 600 14px/20px system-ui, -apple-system, "Hiragino Sans", sans-serif; }
    #tag.on { display: grid; }
    #tag.grey { background: #FAF9F5; color: #141413; border: 0.5px solid rgba(31, 30, 29, 0.3); }
    #mark { width: 14px; height: 14px; border-radius: 50%; background: #fff; grid-row: 1 / span 2;
      box-shadow: 0 0 0 4px rgba(255, 255, 255, 0.45); }
    #tag.grey #mark { background: #8c8c8c; box-shadow: 0 0 0 4px rgba(140, 140, 140, 0.25); }
    #tag-title { grid-column: 2; font-size: 12px; font-weight: 500; opacity: 0.9; }
    #tag-text { grid-column: 2; font-size: 14px; font-weight: 600; }
    #resume { grid-column: 3; grid-row: 1 / span 2; height: 32px; padding: 0 14px; border: 0;
      border-radius: 8px; background: #191919; color: #fff; cursor: pointer; white-space: nowrap;
      font: 600 13px/20px system-ui, -apple-system, "Hiragino Sans", sans-serif; }
    #resume:hover { background: #3c3c3c; }
    #resume[hidden] { display: none; }
    #cursor { position: fixed; left: 0; top: 0; z-index: 2147483646; pointer-events: none; display: none;
      transition: transform 180ms cubic-bezier(0.2, 0, 0, 1);
      filter: drop-shadow(0 0 4px rgba(${GLOW}, 0.9)) drop-shadow(0 0 10px rgba(${GLOW}, 0.45)); }
    #cursor.on { display: block; }
    .ring { position: fixed; z-index: 2147483646; pointer-events: none; width: 34px; height: 34px;
      margin: -17px 0 0 -17px; border-radius: 50%; border: 3px solid rgb(${TAG});
      background: rgba(${TAG}, 0.3); animation: orca-ring 650ms ease-out forwards; }
    @keyframes orca-ring { from { transform: scale(0.22); opacity: 1; } to { transform: scale(1); opacity: 0; } }
    #notice { position: fixed; left: 50%; bottom: 88px; transform: translateX(-50%); z-index: 2147483647;
      display: none; padding: 10px 16px; border-radius: 18px; background: #FAF9F5; color: #141413;
      border: 0.5px solid rgba(31, 30, 29, 0.3); font: 500 13px/18px system-ui, -apple-system, "Hiragino Sans", sans-serif; }
    #notice.on { display: block; }
    #prod { display: none; padding: 1px 7px; border-radius: 6px; background: rgb(${TAG}); color: #fff;
      font-size: 11px; line-height: 16px; font-weight: 700; }
    #prod.on { display: inline-block; }
    #group { position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%); z-index: 2147483647;
      display: none; align-items: center; gap: 10px; padding: 6px 6px 6px 14px; white-space: nowrap;
      background: #FAF9F5; color: #141413; border: 0.5px solid rgba(31, 30, 29, 0.3); border-radius: 14px;
      box-shadow: 0 40px 80px 0 rgba(0, 0, 0, 0.15);
      font: 500 13px/18px system-ui, -apple-system, "Hiragino Sans", sans-serif; }
    #group.on { display: flex; }
    #group-sep { width: 0.5px; align-self: stretch; margin: 4px 0; background: rgba(31, 30, 29, 0.3); }
    #group button { display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 0;
      border-radius: 8px; background: transparent; color: #141413; cursor: pointer; }
    #group button:hover { background: #F0EEE6; }
    @media (prefers-reduced-motion: reduce) { #glow-inner { animation: none; opacity: 0.85; } #cursor { transition: none; } }
    @media print { #glow, #stop, #tag, #cursor, #notice, #group { display: none !important; } }
  </style>
  <div id="glow"><div id="glow-inner"></div></div>
  <button id="stop" type="button" tabindex="-1">${STOP_ICON}<span id="prod">本番サイト</span><span>AIを止める</span></button>
  <div id="group" role="status">${MARK}<span>AIがこのまとまりの別のタブで作業中です</span><span id="group-sep"></span>
    <button id="group-open" type="button" tabindex="-1" title="作業中のタブを開く" aria-label="作業中のタブを開く">${OPEN_ICON}</button>
    <button id="group-dismiss" type="button" tabindex="-1" title="閉じる" aria-label="閉じる">${CLOSE_ICON}</button></div>
  <div id="tag" role="status"><span id="mark"></span><div id="tag-title"></div><div id="tag-text"></div>
    <button id="resume" type="button" tabindex="-1">AIに戻す</button></div>
  <div id="cursor">${CURSOR}</div>
  <div id="notice" role="status"></div>`

  const $ = (id) => root.getElementById(id)
  let control = null
  let group = null
  // A note from the app, e.g. an action the person's own words approved (design.md 12節 3).
  let note = null
  let noteTimer = null
  let managed = false
  let pressedAt = 0
  let lastInputAt = 0
  let fadeTimer = null
  let noticeTimer = null
  // The cursor appears where the agent last pointed; before that there is nowhere to draw it.
  let pointed = false
  // CDP clicks are isTrusted, so an agent click that lands on the overlay is told apart by the
  // cursor press the app reports for every agent click (it may arrive just after the click).
  let agentPressedAt = 0
  const AGENT_PRESS_WINDOW_MS = 1_000
  const fromPerson = (handler) => () => {
    const clickedAt = Date.now()
    setTimeout(() => {
      if (Math.abs(agentPressedAt - clickedAt) > AGENT_PRESS_WINDOW_MS) {
        handler()
      }
    }, 300)
  }

  function mount() {
    if (!host.isConnected) {
      document.documentElement.appendChild(host)
    }
  }

  function render() {
    const phase = managed && control ? control.phase : null
    const working = phase === 'available' && control.agentRecentlyActive
    $('glow').classList.toggle('on', Boolean(working))
    $('stop').classList.toggle('on', Boolean(working))
    $('cursor').classList.toggle('on', Boolean(working) && pointed)
    $('prod').classList.toggle('on', Boolean(working && control.production))
    $('group').classList.toggle(
      'on',
      // A tab the agent never touched has no state yet; it is still the agent's to show.
      Boolean(managed && group?.active && (phase === null || phase === 'available') && !working)
    )
    const tag = $('tag')
    const resume = $('resume')
    if (phase === 'paused' && control.waitEnded) {
      tag.className = 'on grey'
      $('tag-title').textContent = 'AIの待ちが終わりました'
      $('tag-text').textContent = '続きは会話から頼めます'
      resume.hidden = true
    } else if ((phase === 'paused' || phase === 'pausing') && control.handoff) {
      // A request raised mid-action (a page's own confirmation) shows at once; the button
      // waits until the action in flight ends.
      tag.className = 'on'
      $('tag-title').textContent = 'AIからのお願い'
      $('tag-text').textContent = control.handoff.reason
      resume.hidden = phase === 'pausing'
    } else if (phase === 'paused') {
      tag.className = 'on grey'
      $('tag-title').textContent = 'AIを止めています'
      $('tag-text').textContent = '操作が終わったら「AIに戻す」を押すと、AIが続きをします。'
      resume.hidden = false
    } else if (phase === 'pausing') {
      tag.className = 'on grey'
      $('tag-title').textContent = 'AIを止めています'
      $('tag-text').textContent = 'AIの操作が終わるのを待っています…'
      resume.hidden = true
    } else if (managed && note) {
      tag.className = 'on grey'
      $('tag-title').textContent = note.title
      $('tag-text').textContent = note.text
      resume.hidden = true
    } else {
      tag.className = ''
    }
    if (phase !== null || (managed && (note || group?.active))) {
      mount()
    }
    // The agent's activity flag goes stale on its own; fade with the app's 20 s window.
    clearTimeout(fadeTimer)
    if (working) {
      fadeTimer = setTimeout(() => {
        if (control) {
          control = { ...control, agentRecentlyActive: false }
          render()
        }
      }, 20_500)
    }
  }

  function notice(text) {
    $('notice').textContent = text
    $('notice').classList.add('on')
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => $('notice').classList.remove('on'), 3_000)
  }

  // Why: after the extension reloads, this old copy stays in open tabs and sendMessage throws
  // synchronously ("Extension context invalidated"), which .catch never sees.
  function send(message) {
    if (!chrome.runtime?.id) {
      return Promise.reject(new Error('extension reloaded'))
    }
    try {
      return chrome.runtime.sendMessage(message)
    } catch (error) {
      return Promise.reject(error)
    }
  }

  function ask(type) {
    send({ type }).catch(() => {})
  }

  $('stop').addEventListener(
    'click',
    fromPerson(() => {
      pressedAt = Date.now()
      ask('ORCA_STOP')
      // Claude in Chrome shows the same kind of notice when its stop goes unheard (4-2).
      setTimeout(() => {
        if (pressedAt && control?.phase === 'available') {
          notice('AIに届きませんでした。Orchimera の画面から止めてください。')
        }
      }, 1_500)
    })
  )
  $('resume').addEventListener(
    'click',
    fromPerson(() => ask('ORCA_RESUME'))
  )
  $('group-open').addEventListener(
    'click',
    fromPerson(() => ask('ORCA_OPEN_WORKING_TAB'))
  )
  $('group-dismiss').addEventListener(
    'click',
    fromPerson(() => ask('ORCA_DISMISS_GROUP'))
  )

  // From permission-watch.js in the page's world (Orchimera tabs only).
  document.addEventListener('__orca_site_permission', (event) => {
    if (managed && typeof event.detail === 'string') {
      send({ type: 'ORCA_SITE_PERMISSION', permission: event.detail }).catch(() => {})
    }
  })

  // The person's own input while the phone may be watching (design.md 8節).
  const onInput = (event) => {
    if (!event.isTrusted || !managed || host.contains(event.target)) {
      return
    }
    const now = Date.now()
    if (now - lastInputAt > 2_000) {
      lastInputAt = now
      ask('ORCA_INPUT')
    }
  }
  // Set just before each agent click or Enter reaches the page (sw.js armAgentPress).
  let agentArmedAt = 0
  const AGENT_ARM_MS = 1_500
  // A new-tab link the agent presses opens behind instead: in front, Chrome would take the
  // person's screen (11/27, a Slack link the agent clicked raised Chrome over Orchimera).
  const onAgentLink = (event) => {
    if (!managed || !event.isTrusted || Date.now() - agentArmedAt > AGENT_ARM_MS) {
      return
    }
    const anchor = event
      .composedPath()
      .find((node) => node instanceof HTMLAnchorElement && node.href)
    if (!anchor || !/^https?:/i.test(anchor.href)) {
      return
    }
    const target = (anchor.getAttribute('target') ?? '').toLowerCase()
    const namedTarget = target !== '' && !['_self', '_parent', '_top'].includes(target)
    if (!namedTarget && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.button !== 1) {
      return
    }
    event.preventDefault()
    event.stopImmediatePropagation()
    agentArmedAt = 0
    send({ type: 'ORCA_OPEN_BEHIND', url: anchor.href }).catch(() => {})
  }
  window.addEventListener('click', onAgentLink, { capture: true })
  window.addEventListener('auxclick', onAgentLink, { capture: true })

  window.addEventListener('pointerdown', onInput, { capture: true, passive: true })
  window.addEventListener('keydown', onInput, { capture: true, passive: true })

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'ORCA_AGENT_PRESS') {
      agentArmedAt = Date.now()
      sendResponse(true)
      return
    }
    if (message?.type === 'ORCA_CONTROL') {
      managed = true
      if (message.control.phase !== 'available') {
        pressedAt = 0
      }
      control = message.control
      render()
    } else if (message?.type === 'ORCA_RELEASED') {
      managed = false
      control = null
      group = null
      note = null
      render()
    } else if (message?.type === 'ORCA_GROUP') {
      managed = true
      group = message.group
      render()
    } else if (message?.type === 'ORCA_NOTICE') {
      note = { title: String(message.title ?? ''), text: String(message.text ?? '') }
      clearTimeout(noteTimer)
      noteTimer = setTimeout(() => {
        note = null
        render()
      }, 10_000)
      managed = true
      render()
    } else if (message?.type === 'ORCA_CURSOR') {
      const cursor = $('cursor')
      cursor.style.transform = `translate(${message.x}px, ${message.y}px)`
      if (!pointed) {
        pointed = true
        render()
      }
      if (message.pressed) {
        agentPressedAt = Date.now()
        const ring = document.createElement('div')
        ring.className = 'ring'
        ring.style.left = `${message.x}px`
        ring.style.top = `${message.y}px`
        root.appendChild(ring)
        setTimeout(() => ring.remove(), 700)
      }
    }
  })

  // Like Claude in Chrome's heartbeat: drop everything once this tab is no longer ours.
  const sync = () =>
    send({ type: 'ORCA_GET_STATE' })
      .then((state) => {
        managed = Boolean(state?.managed)
        control = managed ? state.control : null
        group = managed ? (state.group ?? null) : null
        render()
      })
      .catch(() => {
        managed = false
        render()
      })
  void sync()
  setInterval(sync, 5_000)
})()
