/** Local DSH client plugin. Only the footer adapter depends on the shell's React instance. */
import { createElement, useEffect, useRef } from 'react'
import { createControl } from './control.ts'
import type { DeviceIndicator, DevicePanel } from './ssh-device-api.ts'
import { element } from './ssh-ui/dom.ts'
import { mountDevicePicker } from './ssh-ui/picker.ts'
import { mountDeviceTrigger } from './ssh-ui/trigger.ts'
import { createWorkspaces } from './ssh-ui/workspaces.ts'

type Dispose = () => void
interface ClientContext {
  effect(start: () => Dispose): unknown
  slots: {
    inject(name: string, register: () => Dispose): unknown
    register(options: { name: string; id: string }, component: (props: { wide: boolean }) => React.ReactElement): Dispose
  }
}

export const inject = ['slots']

function offlineNotice(retry: () => void): Dispose {
  const host = element('div')
  const root = host.attachShadow({ mode: 'closed' })
  const zh = /^zh\b/i.test(document.documentElement.lang || navigator.language)
  const message = element('span', '', zh ? 'SSH 设备服务已断开' : 'SSH device service disconnected')
  message.setAttribute('role', 'alert')
  const button = element('button', '', zh ? '重试' : 'Retry')
  button.type = 'button'
  button.addEventListener('click', retry)
  root.append(element('style', '', `
    :host { position: fixed; bottom: 60px; left: 8px; z-index: 1090; display: flex; align-items: center;
      max-width: calc(100vw - 16px); box-sizing: border-box; gap: 12px; padding: 10px 12px; border-radius: 12px;
      background: var(--dsw-alias-bg-layer-1, Canvas); color: var(--dsw-alias-label-primary, CanvasText);
      box-shadow: 0 2px 16px #0002; font: 13px system-ui, sans-serif; }
    button { flex: none; cursor: pointer; font: inherit; border: none; color: inherit; border-radius: 8px;
      padding: 7px 12px; background: var(--dsw-alias-interactive-bg-hover, #8882); }
  `), message, button)
  document.body.append(host)
  return () => host.remove()
}

/** Register one footer entry per local DSH application and release the frames on plugin unload. */
export function apply(ctx: ClientContext): void {
  const listeners = new Set<(value: DeviceIndicator) => void>()
  let indicator: DeviceIndicator = { phase: 'local' }
  let panel: DevicePanel | undefined
  let renderPanel: ((value: DevicePanel) => void) | undefined
  let closePicker: Dispose | undefined
  let dismissNotice: Dispose | undefined
  let control: ReturnType<typeof createControl>
  let workspaces: ReturnType<typeof createWorkspaces> | undefined
  let generation = 0

  const open = (): void => {
    if (dismissNotice) start()
    else control?.open()
  }
  function closePanel(): void {
    if (!closePicker) return
    closePicker()
    closePicker = undefined
    // show() can arrive while the modal still makes its new sibling inert.
    workspaces?.focus()
  }
  function showPanel(): void {
    if (closePicker) return
    closePicker = mountDevicePicker({
      send(action) { control?.send(action) },
      subscribe(listener) {
        renderPanel = listener
        if (panel) listener(panel)
        return () => { renderPanel = undefined }
      },
    })
  }
  function setIndicator(value: DeviceIndicator): void {
    indicator = value
    for (const listener of listeners) listener(value)
    workspaces?.update(value)
  }
  function start(): void {
    const current = ++generation
    control?.dispose()
    control = createControl({
      update(value, model) {
        if (generation !== current) return
        dismissNotice?.()
        dismissNotice = undefined
        panel = model
        setIndicator(value)
        renderPanel?.(model)
      },
      showPanel() { if (generation === current) showPanel() },
      closePanel() { if (generation === current) closePanel() },
      workspace(data) { if (generation === current) workspaces?.workspace(data) },
      show(id) { if (generation === current) workspaces?.show(id) },
      local() { if (generation === current) workspaces?.local() },
      remove(id) { if (generation === current) workspaces?.remove(id) },
      offline() {
        if (generation !== current) return
        closePanel()
        workspaces?.clear()
        panel = undefined
        setIndicator({ phase: 'error' })
        dismissNotice ??= offlineNotice(start)
      },
    })
  }

  function DeviceFooter({ wide }: { wide: boolean }) {
    const ref = useRef<HTMLDivElement>(null)
    useEffect(() => {
      const seat = ref.current
      if (!seat) return
      // The slot renders list entries in one flex row; stack independent full-width actions.
      const stack = seat.closest('[data-slot="sidebar.footer.action"]')?.parentElement
      const original = stack?.style.flexDirection
      if (stack) stack.style.flexDirection = 'column'
      const dispose = mountDeviceTrigger({
        open,
        subscribe(listener) {
          listeners.add(listener)
          listener(indicator)
          return () => { listeners.delete(listener) }
        },
      }, seat)
      return () => {
        dispose()
        if (stack && stack.style.flexDirection === 'column') stack.style.flexDirection = original ?? ''
      }
    }, [])
    return createElement('div', { ref, style: { width: wide ? '100%' : 36, minWidth: 0, flex: 'none' } })
  }

  ctx.effect(() => {
    start()
    if (!control) return () => {}
    workspaces = createWorkspaces({
      open,
      ready(id) { control?.ready(id) },
      failed(id) { control?.failed(id) },
    })
    const name = 'sidebar.footer.action'
    ctx.slots.inject(name, () => ctx.slots.register({ name, id: 'ssh-devices' }, DeviceFooter))
    return () => {
      generation++
      closePanel()
      dismissNotice?.()
      workspaces?.dispose()
      control?.dispose()
      listeners.clear()
    }
  })
}

export default { inject, apply }
