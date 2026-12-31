/** Sidebar control for local and remote pages. The only outbound event opens the trusted picker. */
import type { DeviceIndicator, DeviceTriggerApi } from '../ssh-device-api.ts'
import { element, icon, statusText } from './dom.ts'

const styles = `
  :host { display: block; width: 100%; min-width: 0; flex: none; container-type: inline-size; }
  button {
    display: flex; align-items: center; width: 100%; height: 36px;
    padding: 0 calc(var(--dsh-sidebar-row-padding, 12px) - var(--dsh-sidebar-paint-inset, 3px));
    gap: var(--dsh-sidebar-label-gap, 6px); box-sizing: border-box;
    border: 0; border-inline: var(--dsh-sidebar-paint-inset, 3px) solid transparent;
    border-radius: var(--dsw-radius-md, 12px); background: transparent; background-clip: padding-box;
    color: var(--dsw-alias-label-primary, inherit); cursor: pointer; font: inherit; user-select: none;
    font-size: 14px; line-height: 22px; -webkit-app-region: no-drag;
  }
  button:hover, button:active { background-color: var(--dsw-alias-interactive-bg-hover, #80808020); }
  button:focus-visible { outline: 2px solid var(--dsw-alias-button-info-fill, Highlight); outline-offset: -2px; }
  svg { flex: none; width: 16px; height: 16px; }
  .glyph { display: flex; position: relative; }
  .glyph::after {
    content: ''; position: absolute; right: -1px; bottom: -1px;
    width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-state-success-primary, #209969);
  }
  [data-phase=error] .glyph::after { background: var(--dsw-alias-state-error-primary, #df4545); }
  [data-phase=connecting] .glyph::after, [data-phase=reconnecting] .glyph::after { background: #d88a16; }
  .label { text-align: start; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  @container (max-width: 104px) {
    button { justify-content: center; margin: auto; width: 36px; padding: 0; border: 0; }
    .label, button > svg { display: none; }
    .glyph svg { width: 18px; height: 18px; }
  }
`

// Older shells without slot markers end their sidebar with two stacks for actions and settings.
function legacyActions(): Element | undefined {
  const scroll = document.querySelector('[data-sidebar-scrollport]')
  let column = scroll?.parentElement?.parentElement ?? document.querySelector('[data-sidebar-toggle]')?.parentElement
  while (column && column !== document.body) {
    const foot = column.lastElementChild
    if (foot?.previousElementSibling && foot.firstElementChild?.matches('div') &&
      foot.lastElementChild?.matches('div') && foot.childElementCount >= 2 &&
      !foot.querySelector('[data-sidebar-toggle]')) return foot.firstElementChild
    column = column.parentElement
  }
}

/**
 * @param api - Indicator updates and a request to open the trusted picker.
 * @param placement - A local slot element, or a callback once the remote sidebar has mounted.
 * @returns A disposer that stops observing the page and removes the control.
 */
export function mountDeviceTrigger(api: DeviceTriggerApi, placement: HTMLElement | (() => void)): () => void {
  const host = element('div')
  const root = host.attachShadow({ mode: 'closed' })
  const button = element('button')
  button.type = 'button'
  button.setAttribute('aria-haspopup', 'dialog')
  const glyph = element('span', 'glyph')
  const label = element('bdi', 'label')
  button.append(glyph, label, icon('switch'))
  root.append(element('style', '', styles), button)
  const open = (event: MouseEvent): void => {
    if (event.isTrusted && host.isConnected) api.open()
  }
  button.addEventListener('click', open)

  let state: DeviceIndicator = { phase: 'local' }
  let footer: Element | null = null
  let announced = false
  function render(): void {
    const lang = document.querySelector('html')?.lang || navigator.language
    const t = /^zh\b/i.test(lang) ? statusText.zh : statusText.en
    const local = state.phase === 'local'
    const remote = state.label ?? t[state.phase]
    const name = local ? t.local : remote
    const description = [t.devices, name]
    if (name !== t[state.phase]) description.push(t[state.phase])
    button.title = description.join(' · ')
    button.setAttribute('aria-label', button.title)
    button.dataset.phase = state.phase
    glyph.replaceChildren(icon(local ? 'computer' : 'terminal'))
    label.textContent = name
  }

  function place(): void {
    if (placement instanceof HTMLElement) {
      if (host.parentElement !== placement) placement.append(host)
      return
    }
    const settings = document.querySelector('[data-slot="sidebar.settings"]')
    const actions = document.querySelector('[data-slot="sidebar.footer.action"]')?.parentElement
      ?? (settings ? undefined : legacyActions())
    const area = settings?.parentElement
    footer = actions?.parentElement ?? area?.parentElement ?? null
    if (footer) {
      // In wide mode the account notice floats upward. Place the button below its zero-height row.
      const launcher = settings?.querySelector('[data-slot="settings.launcher"]')?.parentElement
      const notice = settings?.querySelector('[data-slot="settings.notice"]')?.parentElement?.parentElement
      if (launcher && notice && !notice.hidden && launcher.parentElement === notice.parentElement) {
        if (host.nextElementSibling !== launcher) launcher.before(host)
      } else if (actions) {
        if (actions.nextElementSibling !== host) actions.after(host)
      } else if (area && host.nextElementSibling !== area) area.before(host)
      if (!announced && host.isConnected && document.querySelector('[data-sidebar-toggle]')) {
        announced = true
        placement()
      }
    } else host.remove()
  }

  // Watch for React replacing the footer, without rescanning the document on each chat update.
  const observer = new MutationObserver((records) => {
    if (!host.isConnected || records.some(record => record.attributeName === 'lang' && record.target === document.documentElement)) render()
    if (placement instanceof HTMLElement) return
    if (announced && footer?.isConnected && host.isConnected && !records.some(record => footer?.contains(record.target))) return
    place()
  })
  if (placement instanceof HTMLElement) observer.observe(document.documentElement, { attributeFilter: ['lang'] })
  else observer.observe(document, { childList: true, subtree: true, attributeFilter: ['lang', 'hidden'] })
  const unsubscribe = api.subscribe((next) => {
    state = next
    render()
    place()
  })
  return () => {
    unsubscribe()
    observer.disconnect()
    button.removeEventListener('click', open)
    host.remove()
  }
}
