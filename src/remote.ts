/** Injected into the remote DSH page. Only the displayed device and picker gesture cross frames. */
import type { DeviceIndicator } from './ssh-device-api.ts'
import { mountDeviceTrigger } from './ssh-ui/trigger.ts'

const parentOrigin = 'dsh-app://app'

if (window !== window.parent && window.parent === window.top) {
  const dispose = mountDeviceTrigger({
    open() { window.parent.postMessage({ type: 'dsh-ssh-open' }, parentOrigin) },
    subscribe(listener) {
      const receive = (event: MessageEvent): void => {
        if (event.source !== window.parent || event.origin !== parentOrigin) return
        const data = event.data
        if (data?.type !== 'dsh-ssh-indicator') return
        if (data.phase !== 'connected' && data.phase !== 'reconnecting') return
        const indicator: DeviceIndicator = { phase: data.phase }
        if (typeof data.label === 'string') listener({ ...indicator, label: data.label })
        else listener(indicator)
      }
      window.addEventListener('message', receive)
      listener({ phase: 'connecting' })
      return () => window.removeEventListener('message', receive)
    },
  }, () => window.parent.postMessage({ type: 'dsh-ssh-ready' }, parentOrigin))
  window.addEventListener('pagehide', dispose, { once: true })
}
