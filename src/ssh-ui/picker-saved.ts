/** The saved-device list and the menu shared by its rows. */
import type { DevicePanel, DevicePickerApi } from '../ssh-device-api.ts'
import { validLabel } from '../ssh-device-policy.ts'
import { element, icon } from './dom.ts'
import { action } from './picker-controls.ts'
import type { pickerText } from './picker-text.ts'

type Device = DevicePanel['saved'][number]
type Texts = typeof pickerText.en

export function savedDevices(root: ShadowRoot, t: Texts, local: HTMLButtonElement, send: DevicePickerApi['send'], onClose: () => void) {
  const section = element('section', 'saved')
  const heading = element('h2', 'caption', t.myDevices)
  heading.id = 'saved-devices'
  const list = element('ul', 'saved-list')
  list.setAttribute('aria-labelledby', heading.id)
  const empty = element('p', 'empty', t.noSaved)
  section.append(heading, list, empty)

  const rows = new Map<number, ReturnType<typeof createRow>>()
  let current: ReturnType<typeof createRow> | undefined
  let editor: HTMLElement | undefined
  let editFrom: HTMLButtonElement | undefined
  const surface = element('div', 'device-surface')
  const menu = element('div', 'device-menu')
  menu.id = 'device-menu'
  menu.setAttribute('role', 'menu')

  function item(text: string, run: () => void, role = 'menuitem') {
    const button = action(text, run)
    button.setAttribute('role', role)
    button.tabIndex = -1
    return button
  }

  function perform(event: Parameters<DevicePickerApi['send']>[0]): void {
    close()
    send(event)
  }

  const auto = item(t.autoConnect, () => {
    if (current) perform({ type: 'autoConnect', id: current.device.id, enabled: !current.device.autoConnect })
  }, 'menuitemcheckbox')
  const autoCheck = element('span', 'menu-check')
  autoCheck.append(icon('check'))
  auto.append(autoCheck)
  const reconnect = item(t.reconnect, () => { if (current) perform({ type: 'reconnect', id: current.device.id }) })
  const disconnect = item(t.disconnect, () => { if (current) perform({ type: 'disconnect', id: current.device.id }) })
  const rename = item(t.rename, showRename)
  const forget = item(t.forget, showForget)
  forget.classList.add('danger')
  menu.append(auto, reconnect, disconnect, rename, forget)

  function close(restore = true, notify = true): void {
    if (!current) return
    const { options } = current
    current = undefined
    editor = editFrom = undefined
    options.setAttribute('aria-expanded', 'false')
    options.removeAttribute('aria-controls')
    surface.remove()
    surface.replaceChildren()
    if (restore) options.focus()
    if (notify) onClose()
  }

  function syncMenu(device: Device): void {
    menu.setAttribute('aria-label', t.deviceOptions(device.label))
    auto.setAttribute('aria-checked', String(device.autoConnect))
    const moveFocus = root.activeElement === disconnect
    disconnect.disabled = device.phase === 'offline' && !device.autoConnect
    if (moveFocus && disconnect.disabled) reconnect.focus()
  }

  function open(row: NonNullable<typeof current>, last = false): void {
    close(false, false)
    current = row
    syncMenu(row.device)
    row.options.setAttribute('aria-expanded', 'true')
    row.options.setAttribute('aria-controls', menu.id)
    surface.replaceChildren(menu)
    row.row.append(surface)
    const focus = last ? forget : auto
    focus.focus()
    surface.scrollIntoView({ block: 'nearest' })
  }

  function returnToMenu(): void {
    editor = undefined
    surface.replaceChildren(menu)
    editFrom?.focus()
    editFrom = undefined
  }

  function edit(form: HTMLElement, from: HTMLButtonElement, focus: HTMLElement): void {
    editor = form
    editFrom = from
    surface.replaceChildren(form)
    focus.focus()
    surface.scrollIntoView({ block: 'nearest' })
  }

  function showRename(): void {
    if (!current) return
    const { id, label } = current.device
    const form = element('form', 'device-edit')
    const field = element('label', 'field', t.displayName)
    const input = element('input')
    input.value = label
    input.autocomplete = 'off'
    input.spellcheck = false
    input.setAttribute('aria-label', t.displayName)
    const hint = element('p', 'hint', t.defaultName)
    hint.id = 'device-name-hint'
    const error = element('p', 'error')
    error.id = 'device-name-error'
    error.setAttribute('role', 'alert')
    input.setAttribute('aria-describedby', hint.id)
    field.append(input)
    const buttons = element('div', 'actions')
    const save = element('button', 'primary', t.save)
    save.type = 'submit'
    buttons.append(action(t.cancel, returnToMenu), save)
    form.append(field, hint, error, buttons)
    form.addEventListener('input', () => {
      input.removeAttribute('aria-invalid')
      input.setAttribute('aria-describedby', hint.id)
      error.textContent = ''
    })
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      if (!validLabel(input.value)) {
        input.setAttribute('aria-invalid', 'true')
        input.setAttribute('aria-describedby', `${hint.id} ${error.id}`)
        error.textContent = t.invalidName
        input.focus()
        return
      }
      perform({ type: 'rename', id, label: input.value.trim() })
    })
    edit(form, rename, input)
    input.select()
  }

  function showForget(): void {
    if (!current) return
    const { id, label } = current.device
    const confirm = element('div', 'device-edit')
    confirm.setAttribute('role', 'group')
    const message = element('p', 'hint', t.confirmForget(label))
    message.id = 'device-remove-confirmation'
    confirm.setAttribute('aria-labelledby', message.id)
    const buttons = element('div', 'actions')
    const cancel = action(t.cancel, returnToMenu)
    cancel.setAttribute('aria-describedby', message.id)
    const remove = action(t.forget, () => { perform({ type: 'forget', id }) }, 'secondary danger')
    buttons.append(cancel, remove)
    confirm.append(message, buttons)
    edit(confirm, forget, cancel)
  }

  menu.addEventListener('keydown', (event) => {
    if (event.isComposing) return
    if (event.key === 'Tab') {
      close()
      return
    }
    const choices = Array.from(menu.querySelectorAll<HTMLButtonElement>('button:enabled'))
    const index = choices.indexOf(event.target as HTMLButtonElement)
    let next: HTMLButtonElement | undefined
    if (event.key === 'ArrowDown') next = choices[(index + 1) % choices.length]
    else if (event.key === 'ArrowUp') next = choices[(index - 1 + choices.length) % choices.length]
    else if (event.key === 'Home') next = choices[0]
    else if (event.key === 'End') next = choices.at(-1)
    if (!next) return
    event.preventDefault()
    next.focus()
  })

  function createRow(device: Device) {
    const id = device.id
    const row = element('li', 'saved-device')
    row.dataset.deviceId = String(id)
    const controls = element('div', 'device-controls')
    const select = element('button', 'row')
    select.type = 'button'
    select.dataset.deviceId = String(id)
    select.addEventListener('click', () => {
      close(false)
      send({ type: 'switch', id })
    })
    const details = element('span', 'name details')
    const label = element('bdi', 'saved-label')
    const address = element('bdi', 'saved-address')
    address.id = `device-address-${id}`
    const status = element('span', 'status device-phase')
    status.id = `device-phase-${id}`
    details.append(label, address, status)
    const check = icon('check')
    select.append(icon('terminal'), details, check)
    const options = action(t.deviceOptions(device.label), () => {
      if (current === result && !editor) close()
      else open(result)
    }, 'icon device-options', 'more')
    options.dataset.deviceId = String(id)
    options.setAttribute('aria-haspopup', 'menu')
    options.setAttribute('aria-expanded', 'false')
    options.addEventListener('keydown', (event) => {
      if (event.isComposing || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
      event.preventDefault()
      open(result, event.key === 'ArrowUp')
    })
    const error = element('p', 'error device-error')
    error.id = `saved-device-error-${id}`
    error.setAttribute('role', 'status')
    controls.append(select, options)
    row.append(controls, error)
    const result = { row, select, options, device, update }
    return result

    function update(next: Device): void {
      result.device = next
      label.textContent = next.label
      address.hidden = next.address === next.label
      address.textContent = next.address
      status.textContent = t.savedPhase[next.phase]
      status.dataset.phase = next.phase
      select.title = address.hidden ? next.label : `${next.label}\n${next.address}`
      select.setAttribute('aria-label', t.selectDevice(next.label))
      const description = [address.hidden ? '' : address.id, status.id, next.error ? error.id : '']
      select.setAttribute('aria-describedby', description.filter(Boolean).join(' '))
      if (next.active) select.setAttribute('aria-current', 'true')
      else select.removeAttribute('aria-current')
      check.toggleAttribute('hidden', !next.active)
      const title = t.deviceOptions(next.label)
      options.title = title
      options.setAttribute('aria-label', title)
      if (error.textContent !== (next.error ?? '')) error.textContent = next.error ?? ''
      if (current === result) syncMenu(next)
    }
  }

  return {
    section,
    get managing() { return !!current },
    dismiss() {
      if (!current) return false
      if (editor) returnToMenu()
      else close()
      return true
    },
    closeOutside(path: EventTarget[]) {
      if (current && !path.includes(surface) && !path.includes(current.options)) close(false)
    },
    render(devices: DevicePanel['saved']) {
      const focused = root.activeElement
      const hadFocus = focused instanceof HTMLElement && list.contains(focused)
      const ids = new Set(devices.map(device => device.id))
      for (const [id, row] of rows) {
        if (ids.has(id)) continue
        if (current === row) close(false, false)
        row.row.remove()
        rows.delete(id)
      }
      let next = list.firstElementChild
      for (const device of devices) {
        const row = rows.get(device.id) ?? createRow(device)
        rows.set(device.id, row)
        row.update(device)
        if (row.row === next) next = next.nextElementSibling
        else list.insertBefore(row.row, next)
      }
      empty.hidden = devices.length !== 0
      list.hidden = !empty.hidden
      if (hadFocus && root.activeElement !== focused && !root.activeElement) {
        if (list.contains(focused) && !focused.matches(':disabled')) focused.focus({ preventScroll: true })
        else local.focus()
      }
    },
  }
}
