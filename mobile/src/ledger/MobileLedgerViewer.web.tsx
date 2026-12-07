import { useEffect, useRef } from 'react'
import { View } from 'react-native'
import type { LedgerViewerMessage } from '../../../src/shared/orchimera/ledger-types'
import { decodeLedgerViewerMessage } from './ledger-viewer-message'

export function MobileLedgerViewer({
  html,
  version,
  onMessage
}: {
  html: string
  version: number
  onMessage: (message: LedgerViewerMessage) => void
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  useEffect(() => {
    const receive = (event: MessageEvent): void => {
      if (event.source !== frame.current?.contentWindow) {
        return
      }
      const message = decodeLedgerViewerMessage(event.data)
      if (message) {
        onMessage(message)
      }
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [onMessage])
  return (
    <View style={{ flex: 1 }}>
      <iframe
        key={version}
        ref={frame}
        title="仕事の台帳"
        sandbox="allow-scripts"
        srcDoc={html}
        style={{ border: 0, width: '100%', height: '100%', background: '#0f1115' }}
      />
    </View>
  )
}
