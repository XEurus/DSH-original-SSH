/** Local caption and the remote DSH pages retained by this window. */
import type { DeviceIndicator } from '../ssh-device-api.ts'
import { element, icon, statusText } from './dom.ts'

interface Workspace {
  frame: HTMLIFrameElement
  origin: string
  ready: boolean
  timeout: number
}

interface WorkspaceActions {
  open(): void
  ready(id: number): void
  failed(id: number): void
}

const styles = `
  :host {
    position: fixed; inset: 0; pointer-events: none; z-index: 1090;
    --bar: max(40px, var(--dsh-frame-top-clearance, 0px));
    font: 13px/1.5 system-ui, sans-serif; color: var(--dsw-alias-label-primary, CanvasText);
  }
  .caption {
    display: flex; align-items: center; justify-content: center; height: var(--bar);
    background: var(--dsw-specific-sidebar-fill, Canvas); pointer-events: auto;
    user-select: none; -webkit-app-region: drag;
  }
  .caption[hidden] { display: none; }
  button {
    display: flex; align-items: center; gap: 7px; max-width: max(90px, 100% - 420px);
    border: 0; border-radius: 8px; background: transparent; color: inherit; font: inherit;
    cursor: pointer; padding: 5px 10px; -webkit-app-region: no-drag;
  }
  button:hover { background: var(--dsw-alias-interactive-bg-hover, #80808020); }
  button:focus-visible { outline: 2px solid var(--dsw-alias-button-info-fill, Highlight); }
  button::before { content: ''; flex: none; width: 7px; height: 7px; border-radius: 50%; background: #20a26d; }
  button[aria-busy=true]::before { background: #d88a16; }
  bdi { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  svg { flex: none; width: 16px; height: 16px; }
  iframe {
    position: absolute; inset: var(--bar) 0 0; border: 0; width: 100%; height: calc(100% - var(--bar));
    pointer-events: auto; background: var(--dsw-alias-bg-base, Canvas); -webkit-app-region: no-drag;
  }
  iframe[inert] { visibility: hidden; pointer-events: none; }
`

/** Keep the old workspace live until the candidate has mounted a sidebar and the host commits the switch. */
export function createWorkspaces(actions: WorkspaceActions) {
  const host = element('div')
  const root = host.attachShadow({ mode: 'closed' })
  const caption = element('div', 'caption')
  caption.hidden = true
  const button = element('button')
  button.type = 'button'
  button.setAttribute('aria-haspopup', 'dialog')
  const label = element('bdi')
  button.append('SSH', label, icon('switch'))
  button.addEventListener('click', event => { if (event.isTrusted) actions.open() })
  caption.append(button)
  root.append(element('style', '', styles), caption)
  document.body.append(host)
  const frames = new Map<number, Workspace>()
  let active: Workspace | undefined
  let indicator: DeviceIndicator | undefined

  function update(next: DeviceIndicator): void {
    indicator = next
    if (!active || (next.phase !== 'connected' && next.phase !== 'reconnecting')) return
    const t = /^zh\b/i.test(document.documentElement.lang || navigator.language) ? statusText.zh : statusText.en
    label.textContent = next.label ?? t[next.phase]
    button.title = [t.devices, 'SSH', label.textContent, t[next.phase]].join(' · ')
    button.setAttribute('aria-label', button.title)
    button.setAttribute('aria-busy', String(next.phase === 'reconnecting'))
    active.frame.title = 'SSH · ' + label.textContent
    // Explicit projection: neither a model spread nor a target from a pending switch belongs here.
    active.frame.contentWindow?.postMessage({
      type: 'dsh-ssh-indicator', phase: next.phase, label: next.label,
    }, active.origin)
  }

  function receive(event: MessageEvent): void {
    if (!event.source) return
    for (const [id, workspace] of frames) {
      if (event.source !== workspace.frame.contentWindow || event.origin !== workspace.origin) continue
      if (event.data?.type === 'dsh-ssh-ready') {
        if (!workspace.ready) {
          workspace.ready = true
          window.clearTimeout(workspace.timeout)
          actions.ready(id)
        } else if (workspace === active && indicator) update(indicator)
      } else if (workspace === active && event.data?.type === 'dsh-ssh-open') actions.open()
      return
    }
  }
  window.addEventListener('message', receive)

  // Keep the iframe in place. Removing or reparenting it would reload the
  // workspace, invalidate the one-use launch URL and lose unsent input.
  function local(): void {
    if (active) active.frame.inert = true
    active = undefined
    indicator = undefined
    caption.hidden = true
    label.textContent = ''
    button.title = 'SSH'
    button.setAttribute('aria-label', 'SSH')
    button.setAttribute('aria-busy', 'true')
  }

  function remove(id: number): void {
    const workspace = frames.get(id)
    if (!workspace) return
    frames.delete(id)
    window.clearTimeout(workspace.timeout)
    if (workspace === active) local()
    workspace.frame.remove()
  }

  function clear(): void {
    for (const id of frames.keys()) remove(id)
    indicator = undefined
  }

  return {
    update, local, remove, clear,
    workspace({ id, origin, launchUrl }: { id: number; origin: string; launchUrl: string }) {
      if (frames.has(id)) return
      const url = URL.parse(launchUrl)
      if (!url || url.origin !== origin || url.protocol !== 'http:' || !/^dsh-[a-f0-9]{32}\.localhost$/u.test(url.hostname)
        || !url.port || url.username || url.password || launchUrl !== origin + url.pathname
        || !/^\/\.dsh-ssh-devices\/launch\/[a-zA-Z0-9_-]{43}$/u.test(url.pathname)) {
        actions.failed(id)
        return
      }
      const frame = element('iframe')
      frame.inert = true
      frame.title = 'SSH'
      frame.sandbox.value = 'allow-scripts allow-same-origin allow-forms'
      frame.referrerPolicy = 'no-referrer'
      frame.src = launchUrl
      const timeout = window.setTimeout(() => {
        remove(id)
        actions.failed(id)
      }, 45_000)
      frames.set(id, { frame, origin, ready: false, timeout })
      root.append(frame)
    },
    show(id: number) {
      const candidate = frames.get(id)
      if (!candidate?.ready || candidate === active) return
      // A repeated ready event must never relay the previous workspace's name to its replacement.
      local()
      active = candidate
      candidate.frame.inert = false
      caption.hidden = false
      candidate.frame.focus()
    },
    focus() {
      active?.frame.focus({ preventScroll: true })
    },
    dispose() {
      window.removeEventListener('message', receive)
      clear()
      host.remove()
    },
  }
}
