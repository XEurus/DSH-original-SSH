/** The picker stays in the local document. Only the local control receives its actions. */
import type { DevicePanel, DevicePickerApi } from '../ssh-device-api.ts'
import { element, icon } from './dom.ts'
import { action, manualEntry, promptEntry } from './picker-controls.ts'
import { pickerStyle } from './picker-style.ts'
import { pickerText } from './picker-text.ts'

// Preserve distinguishing suffixes (such as ports) while allowing the middle to elide.
function deviceName(name: string) {
  const label = element('bdi', 'name device')
  label.title = name
  label.append(element('span', 'prefix', name.slice(0, -16)), element('span', 'suffix', name.slice(-16)))
  return label
}

function createView(root: ShadowRoot, api: DevicePickerApi, initial: DevicePanel) {
  const t = pickerText[initial.language]
  const panel = element('dialog', 'panel')
  panel.dataset.shortcutModal = 'ssh-devices'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-modal', 'true')
  const heading = element('h1', 'heading')
  heading.id = 'title'
  panel.setAttribute('aria-labelledby', heading.id)
  const header = element('header', 'header')
  const content = element('div', 'content')
  const summary = element('div', 'summary')
  const current = element('div', 'row')
  current.setAttribute('role', 'status')
  const feedback = element('div', 'feedback')
  const error = element('p', 'error')
  error.setAttribute('role', 'alert')
  error.tabIndex = -1
  error.id = 'device-error'
  const directory = element('div', 'directory')
  const bar = element('div', 'bar')
  const searchBox = element('label', 'search')
  const search = element('input')
  search.type = 'search'
  search.autocomplete = 'off'
  search.spellcheck = false
  search.placeholder = t.search
  search.setAttribute('aria-label', t.search)
  const list = element('div', 'list')
  list.setAttribute('role', 'group')
  list.setAttribute('aria-label', t.hosts)
  let state = initial
  let manual = false
  let challenge: ReturnType<typeof promptEntry> | undefined
  const clear = (): void => { challenge?.clear?.() }
  const send: DevicePickerApi['send'] = (event) => {
    clear()
    api.send(event)
  }
  const close = action(t.close, () => { send({ type: 'close' }) }, 'icon', 'close')
  const refresh = action(t.refresh, () => { send({ type: 'refresh' }) }, 'icon', 'refresh')
  const enter = action(t.manual, () => { manual = true; render(state) }, 'secondary', 'add')
  const entry = manualEntry(t, send, () => { manual = false; render(state) })
  const cancel = action(t.cancel, () => { send({ type: 'cancel' }) }, 'secondary')
  const local = action(t.switchLocal, () => { send({ type: 'local' }) }, 'row', 'computer')
  const retry = action(t.retry, () => { send({ type: 'retry' }) }, 'secondary')
  retry.setAttribute('aria-describedby', error.id)
  header.append(heading, close)
  bar.append(element('span', 'caption', t.hosts), refresh)
  searchBox.append(icon('search'), search)
  directory.append(bar, searchBox, list, enter)
  summary.append(current, local)
  feedback.append(error, retry)
  content.append(summary, feedback)
  panel.append(header, content)
  root.replaceChildren(element('style', '', pickerStyle), panel)

  function filter(): void {
    const terms = search.value.trim().toLowerCase().split(/\s+/)
    const rows: HTMLElement[] = []
    const focused = root.activeElement
    const activeAlias = focused && list.contains(focused) ? focused.textContent : null
    let restore: HTMLButtonElement | undefined
    for (const { alias } of state.devices) {
      const name = alias.toLowerCase()
      if (!terms.every(term => name.includes(term))) continue
      const row = element('button', 'row')
      row.type = 'button'
      row.addEventListener('click', () => { send({ type: 'connect', target: { kind: 'alias', alias } }) })
      const selected = state.phase === 'connected' && alias === state.label
      row.append(icon('terminal'), deviceName(alias))
      row.setAttribute('aria-label', alias)
      if (selected) {
        row.setAttribute('aria-current', 'true')
        row.append(icon('check'))
      }
      row.disabled = state.loading || selected
      if (alias === activeAlias) restore = row
      rows.push(row)
    }
    if (rows.length === 0 && state.loading) {
      list.setAttribute('aria-label', t.loading)
      for (let i = 0; i < 3; i++) rows.push(element('div', 'placeholder'))
    } else {
      list.setAttribute('aria-label', t.hosts)
      if (rows.length === 0) {
        const empty = element('div', 'empty', state.devices.length ? t.noMatches : t.empty)
        empty.setAttribute('role', 'status')
        rows.push(empty)
      }
    }
    list.replaceChildren(...rows)
    if (activeAlias !== null) (restore && !restore.disabled ? restore : search).focus()
  }
  search.addEventListener('input', filter)
  directory.addEventListener('keydown', (event) => {
    if (event.isComposing || state.loading) return
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter'].includes(event.key)) return
    const choices = [...list.querySelectorAll<HTMLButtonElement>('button:enabled')]
    if (event.target === search) {
      if (event.key === 'ArrowDown') choices[0]?.focus()
      else if (event.key === 'Enter' && !event.repeat) {
        // Never redirect Enter from a visible, already connected first match to another host.
        list.querySelector('button')?.click()
      } else return
    } else if (event.target instanceof HTMLButtonElement && list.contains(event.target)) {
      const index = choices.indexOf(event.target)
      if (event.key === 'Home') choices[0]?.focus()
      else if (event.key === 'End') choices.at(-1)?.focus()
      else if (event.key === 'ArrowDown') choices[index + 1]?.focus()
      else if (event.key === 'ArrowUp') (choices[index - 1] ?? search).focus()
      else return
    } else return
    event.preventDefault()
  })
  const dismiss = (): void => {
    send({ type: state.prompt ? 'cancel' : 'close' })
  }
  panel.addEventListener('cancel', (event) => {
    event.preventDefault()
    dismiss()
  })
  panel.addEventListener('click', (event) => {
    if (event.target !== panel) return
    const bounds = panel.getBoundingClientRect()
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) dismiss()
  })
  const onKey = (event: KeyboardEvent): void => {
    event.stopPropagation()
    if (event.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      if (!event.repeat) dismiss()
    }
    if (event.key !== 'Tab') return
    const controls = panel.querySelectorAll<HTMLElement>(':is(button, input):enabled:not([hidden])')
    const first = controls[0]
    const last = controls[controls.length - 1]
    if (event.shiftKey && root.activeElement === first) {
      event.preventDefault()
      last?.focus()
    } else if (!event.shiftKey && root.activeElement === last) {
      event.preventDefault()
      first?.focus()
    }
  }
  panel.addEventListener('keydown', onKey)

  function render(next: DevicePanel): void {
    if (next.prompt?.id !== state.prompt?.id) {
      clear()
      challenge = undefined
    }
    const newError = next.error && (state.error !== next.error || !error.textContent)
    state = next
    const pending = state.phase === 'connecting' || state.phase === 'reconnecting' || !!state.prompt
    heading.textContent = state.prompt ? t.authentication : t.devices
    summary.hidden = !!state.prompt
    local.hidden = state.phase === 'local' || pending
    if (state.phase === 'local' || state.phase === 'connected') current.setAttribute('aria-current', 'true')
    else current.removeAttribute('aria-current')
    if (state.phase === 'local') {
      current.title = t.current
      current.replaceChildren(icon('computer'), element('span', 'name', t.local), icon('check'))
    } else {
      current.title = state.label ?? ''
      const status = element('span', 'status', t[state.phase])
      if (state.phase === 'connected') status.className = 'connected'
      current.replaceChildren(icon('terminal'), deviceName(state.label ?? t.hosts), status)
    }
    retry.hidden = !state.canRetry || pending
    const target = state.retryLabel
    retry.replaceChildren(element('span', 'verb', t.retry))
    if (target) retry.append(' ', deviceName(target))
    retry.title = retry.textContent
    retry.setAttribute('aria-label', retry.title)
    feedback.hidden = !state.error && retry.hidden
    const message = state.error ?? ''
    if (newError || !state.error) {
      error.textContent = state.language === 'zh' ? message.replace(/。$/u, '') : message
    }
    let section: HTMLElement
    let focus: HTMLElement
    if (state.prompt) {
      challenge ??= promptEntry(state.prompt, t, send)
      section = challenge.form
      focus = challenge.focus
    } else if (pending) {
      section = focus = cancel
    } else if (manual) {
      section = entry.form
      focus = entry.focus
    } else {
      section = directory
      focus = search
      refresh.disabled = state.loading
      list.setAttribute('aria-busy', String(state.loading))
      filter()
    }
    if (newError && !pending) focus = error
    if (content.lastElementChild !== section) {
      content.replaceChildren(summary, feedback, section)
      content.scrollTop = 0
      focus.focus()
    } else if (newError || !root.activeElement) focus.focus()
  }

  panel.showModal()
  render(initial)
  return {
    render,
    dispose() {
      clear()
      panel.close()
    },
  }
}

/**
 * @param api - The local plugin control. Closing the dialog also clears any pending input.
 * @returns A disposer that unsubscribes and erases any pending credential.
 */
export function mountDevicePicker(api: DevicePickerApi): () => void {
  const host = element('div')
  const root = host.attachShadow({ mode: 'closed' })
  let view: ReturnType<typeof createView> | undefined
  let unsubscribe: (() => void) | undefined
  const start = (): void => {
    document.body.append(host)
    unsubscribe = api.subscribe((state) => {
      host.toggleAttribute('data-dark', state.dark)
      if (!view || host.lang !== state.language) {
        view?.dispose()
        host.lang = state.language
        view = createView(root, api, state)
      } else view.render(state)
    })
  }
  if (document.querySelector('body')) start()
  else document.addEventListener('DOMContentLoaded', start, { once: true })
  return () => {
    document.removeEventListener('DOMContentLoaded', start)
    unsubscribe?.()
    view?.dispose()
    host.remove()
  }
}
