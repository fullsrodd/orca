import './assets/main.css'
import { StrictMode, useEffect, useRef, useState } from 'react'
import { ArrowUp, Circle, CircleAlert, Phone, PhoneOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { applyStartupAppTheme } from '@/app-shell/appearance/use-app-theme-paint'
import { getOrCreateRendererRoot } from '@/app-shell/startup/react-renderer-root'
import { I18nProvider } from '@/i18n/I18nProvider'
import { useTranslate } from '@/i18n/use-translate'

type Message = { role: 'user' | 'assistant'; text: string; at: number }
type Snapshot = { bot: { name: string }; busy: boolean; messages: Message[] }

function isMessage(value: unknown): value is Message {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'role' in value &&
    (value.role === 'user' || value.role === 'assistant') &&
    'text' in value &&
    typeof value.text === 'string' &&
    'at' in value &&
    typeof value.at === 'number'
  )
}

function parseSnapshot(value: unknown): Snapshot | null {
  if (
    !value ||
    typeof value !== 'object' ||
    !('bot' in value) ||
    !value.bot ||
    typeof value.bot !== 'object' ||
    !('name' in value.bot) ||
    typeof value.bot.name !== 'string' ||
    !('busy' in value) ||
    typeof value.busy !== 'boolean' ||
    !('messages' in value) ||
    !Array.isArray(value.messages) ||
    !value.messages.every(isMessage)
  ) {
    return null
  }
  return { bot: { name: value.bot.name }, busy: value.busy, messages: value.messages }
}

async function waitForIce(peer: RTCPeerConnection): Promise<void> {
  if (peer.iceGatheringState === 'complete') {
    return
  }
  await new Promise<void>((resolve) => {
    const timer = window.setTimeout(resolve, 3_000)
    peer.addEventListener('icegatheringstatechange', () => {
      if (peer.iceGatheringState === 'complete') {
        window.clearTimeout(timer)
        resolve()
      }
    })
  })
}

for (const element of [document.documentElement, document.body]) {
  element.style.background = 'transparent'
  element.style.height = 'auto'
}
applyStartupAppTheme(window.api.settings.getSync())

function DotQuickAsk(): React.JSX.Element {
  const t = useTranslate()
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [calling, setCalling] = useState<'idle' | 'connecting' | 'live'>('idle')
  const input = useRef<HTMLInputElement>(null)
  const call = useRef<{
    peer: RTCPeerConnection
    stream: MediaStream
    audio: HTMLAudioElement
  } | null>(null)
  const stopCall = (): void => {
    const current = call.current
    call.current = null
    current?.peer.close()
    for (const track of current?.stream.getTracks() ?? []) {
      track.stop()
    }
    if (current) {
      current.audio.srcObject = null
    }
    void window.api.dotCall.end().catch(() => undefined)
    setCalling('idle')
  }
  const load = (): void => {
    void window.api.orchimera
      ?.pluginRequest({ plugin: 'orchimera-agent-care', name: 'dot.quickAsk.read' })
      .then((value) => {
        const parsed = parseSnapshot(value)
        if (parsed) {
          setSnapshot(parsed)
        }
        setError('')
      })
      .catch((caught) => setError(caught instanceof Error ? caught.message : String(caught)))
  }
  useEffect(() => {
    load()
    const timer = window.setInterval(load, snapshot?.busy ? 1_000 : 2_000)
    const focus = (): void => input.current?.focus()
    window.addEventListener('focus', focus)
    focus()
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', focus)
    }
  }, [snapshot?.busy])
  useEffect(
    () =>
      window.api.dotCall.onEvent((event) => {
        if (event.type === 'error') {
          setError(event.message)
        }
        if (event.type === 'error' || event.type === 'closed') {
          stopCall()
        }
      }),
    []
  )
  useEffect(
    () => () => {
      const current = call.current
      call.current = null
      current?.peer.close()
      for (const track of current?.stream.getTracks() ?? []) {
        track.stop()
      }
      if (current) {
        current.audio.srcObject = null
      }
      void window.api.dotCall.end().catch(() => undefined)
    },
    []
  )
  const startCall = async (): Promise<void> => {
    if (calling !== 'idle') {
      stopCall()
      return
    }
    setError('')
    setCalling('connecting')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      })
      // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- call.current owns the peer; the unmount effect closes it and stops every media track.
      const peer = new RTCPeerConnection()
      const audio = new Audio()
      audio.autoplay = true
      peer.ontrack = (event) => {
        audio.srcObject = event.streams[0] ?? new MediaStream([event.track])
      }
      for (const track of stream.getTracks()) {
        peer.addTrack(track, stream)
      }
      peer.createDataChannel('oai-events')
      call.current = { peer, stream, audio }
      await peer.setLocalDescription(await peer.createOffer())
      await waitForIce(peer)
      const answer = await window.api.dotCall.start(peer.localDescription?.sdp ?? '')
      await peer.setRemoteDescription({ type: 'answer', sdp: answer.sdp })
      setCalling('live')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
      stopCall()
    }
  }
  const send = (): void => {
    const text = draft.trim()
    if (!text || sending) {
      return
    }
    setSending(true)
    setError('')
    void window.api.orchimera
      ?.pluginRequest({
        plugin: 'orchimera-agent-care',
        name: 'dot.quickAsk.send',
        input: { text },
        timeoutMs: 120_000
      })
      .then(() => {
        setDraft('')
        load()
      })
      .catch((caught) => setError(caught instanceof Error ? caught.message : String(caught)))
      .finally(() => setSending(false))
  }
  return (
    <div className="m-2 overflow-hidden rounded-2xl border border-border bg-popover/95 text-popover-foreground shadow-xl backdrop-blur-xl">
      {snapshot?.messages.length ? (
        <div className="scrollbar-sleek max-h-80 space-y-3 overflow-y-auto border-b border-border px-4 py-3">
          {snapshot.messages.map((message) => (
            <div key={`${message.role}:${message.at}`} className="flex gap-3 text-sm">
              <span className="w-10 shrink-0 text-xs text-muted-foreground">
                {message.role === 'user'
                  ? t('orchimera.quickAsk.you', 'あなた')
                  : t('orchimera.quickAsk.dot', 'dot')}
              </span>
              <p className="min-w-0 flex-1 whitespace-pre-wrap">{message.text}</p>
            </div>
          ))}
        </div>
      ) : null}
      <div className="flex items-center gap-2 px-3 py-2">
        <div className="size-8 shrink-0 rounded-full bg-primary/15 text-center text-lg leading-8">
          <Circle aria-hidden className="m-2 size-4 fill-current" />
        </div>
        <input
          ref={input}
          value={draft}
          disabled={sending}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              send()
            }
          }}
          className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
          placeholder={t('orchimera.quickAsk.placeholder', 'dotに聞く…')}
        />
        <Button
          size="icon-sm"
          variant={calling === 'live' ? 'destructive' : 'ghost'}
          aria-label={
            calling === 'idle'
              ? t('orchimera.quickAsk.startCall', 'dotと音声通話')
              : t('orchimera.quickAsk.endCall', '通話を終了')
          }
          onClick={() => void startCall()}
        >
          {calling === 'idle' ? <Phone /> : <PhoneOff />}
        </Button>
        <Button
          size="icon-sm"
          onClick={send}
          disabled={!draft.trim() || sending}
          aria-label={t('orchimera.quickAsk.send', 'dotに送る')}
        >
          <ArrowUp />
        </Button>
      </div>
      <div className="flex min-h-6 items-center gap-2 border-t border-border px-4 py-1 text-[11px] text-muted-foreground">
        {error ? <CircleAlert className="size-3 text-destructive" /> : null}
        <span className="min-w-0 flex-1 truncate">
          {error ||
            (calling === 'connecting'
              ? t('orchimera.quickAsk.connectingCall', '音声通話に接続中…')
              : calling === 'live'
                ? t('orchimera.quickAsk.calling', 'dotと通話中')
                : sending
                  ? t('orchimera.quickAsk.sending', '送信中…')
                  : snapshot?.busy
                    ? t('orchimera.quickAsk.thinking', 'dotが考えています…')
                    : t('orchimera.quickAsk.idle', '待機中'))}
        </span>
        <span>{t('orchimera.quickAsk.hint', '⌥Spaceで開く・Escで閉じる')}</span>
      </div>
    </div>
  )
}

const root = document.getElementById('root')
if (!root) {
  throw new Error('dot quick ask root missing')
}
getOrCreateRendererRoot(root, import.meta.hot?.data).render(
  <StrictMode>
    <I18nProvider>
      <DotQuickAsk />
    </I18nProvider>
  </StrictMode>
)
