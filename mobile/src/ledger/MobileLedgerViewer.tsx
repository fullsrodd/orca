import { useRef } from 'react'
import { StyleSheet } from 'react-native'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'
import type { LedgerViewerMessage } from '../../../src/shared/orchimera/ledger-types'
import { decodeLedgerViewerMessage } from './ledger-viewer-message'

const MESSAGE_BRIDGE = `
  window.addEventListener('message', function (event) {
    if (event && event.data && window.ReactNativeWebView) {
      window.ReactNativeWebView.postMessage(JSON.stringify(event.data));
    }
  });
  true;
`

export function MobileLedgerViewer({
  html,
  version,
  onMessage
}: {
  html: string
  version: number
  onMessage: (message: LedgerViewerMessage) => void
}) {
  const webView = useRef<WebView>(null)
  const receive = (event: WebViewMessageEvent): void => {
    const message = decodeLedgerViewerMessage(event.nativeEvent.data)
    if (message) {
      onMessage(message)
    }
  }
  return (
    <WebView
      key={version}
      ref={webView}
      style={styles.webView}
      originWhitelist={['*']}
      source={{ html }}
      injectedJavaScriptBeforeContentLoaded={MESSAGE_BRIDGE}
      onMessage={receive}
      javaScriptEnabled
      setSupportMultipleWindows={false}
    />
  )
}

const styles = StyleSheet.create({ webView: { flex: 1, backgroundColor: '#0f1115' } })
