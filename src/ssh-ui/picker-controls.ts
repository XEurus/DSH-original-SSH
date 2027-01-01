/** Native controls for the trusted device panel. */
import type { DevicePickerApi, DevicePrompt } from '../ssh-device-api.ts'
import { element, icon } from './dom.ts'
import type { pickerText } from './picker-text.ts'

type Texts = typeof pickerText.en

/**
 * @param text - Visible label, or accessible name and tooltip for icon buttons.
 * @param run - Action for a single activation.
 * @param style - Optional button treatment.
 * @param glyph - Optional leading icon.
 * @returns A native keyboard-activatable button.
 */
export function action(text: string, run: () => void, style = '', glyph?: Parameters<typeof icon>[0]) {
  const button = element('button', style)
  button.type = 'button'
  if (glyph) button.append(icon(glyph))
  if (button.classList.contains('icon')) {
    button.title = text
    button.setAttribute('aria-label', text)
  } else button.append(element('bdi', 'name', text))
  button.addEventListener('click', run)
  return button
}

function field(label: string, placeholder = '') {
  const row = element('label', 'field', label)
  const input = element('input')
  input.autocomplete = 'off'
  input.spellcheck = false
  input.autocapitalize = 'none'
  input.placeholder = placeholder
  row.append(input)
  return { row, input }
}

/**
 * @param t - Panel copy.
 * @param send - Submit one validated SSH target.
 * @param back - Return to the alias list.
 * @returns A form retained across connection attempts, containing no credentials.
 */
export function manualEntry(t: Texts, send: DevicePickerApi['send'], back: () => void) {
  const form = element('form', 'form')
  form.autocomplete = 'off'
  const host = field(t.host, t.address)
  const user = field(t.user, t.optional)
  const port = field(t.port, '22')
  port.input.inputMode = 'numeric'
  const pair = element('div', 'pair')
  pair.append(user.row, port.row)
  const error = element('p', 'error')
  error.id = 'invalid-target'
  error.setAttribute('role', 'alert')
  const buttons = element('div', 'actions')
  const submit = element('button', 'primary', t.connect)
  submit.type = 'submit'
  buttons.append(action(t.back, back, '', 'back'), submit)
  form.append(element('h2', 'heading', t.manual), host.row, pair, error, buttons)
  const invalid = (input: HTMLInputElement, message: string): void => {
    input.setAttribute('aria-invalid', 'true')
    input.setAttribute('aria-describedby', error.id)
    error.textContent = message
    input.focus()
  }
  form.addEventListener('input', () => {
    for (const { input } of [host, user, port]) {
      input.removeAttribute('aria-invalid')
      input.removeAttribute('aria-describedby')
    }
    error.textContent = ''
  })
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const address = host.input.value.trim()
    const username = user.input.value.trim()
    const number = port.input.value.trim()
    if (!address || address.length > 255 || /[\s@/\\\p{Cc}\p{Cf}]|^-/u.test(address) || /^[^:]+:\d+$/.test(address)) {
      invalid(host.input, t.invalidHost)
      return
    }
    if (username && !/^[a-z0-9_][a-z0-9_.-]{0,252}$/i.test(username)) {
      invalid(user.input, t.invalidUser)
      return
    }
    if (number && (!/^\d+$/.test(number) || Number(number) < 1 || Number(number) > 65535)) {
      invalid(port.input, t.invalidPort)
      return
    }
    send({ type: 'connect', target: {
      kind: 'manual', host: address,
      ...(username && { user: username }), ...(number && { port: Number(number) }),
    } })
  })
  return { form, focus: host.input }
}

/**
 * @param prompt - One outstanding host verification or authentication request.
 * @param t - Panel copy.
 * @param send - Submit a response or cancel the connection.
 * @returns The per-request controls, safe initial focus and credential eraser.
 */
export function promptEntry(prompt: DevicePrompt, t: Texts, send: DevicePickerApi['send']) {
  const form = element('div', 'form')
  const actions = element('div', 'actions')
  const cancel = action(t.cancel, () => { send({ type: 'cancel' }) })
  const host = element('bdi', '', prompt.host)
  host.id = 'host'
  const title = element('h2', 'heading')
  const description = element('p', 'hint')
  description.id = 'instructions'
  form.append(title, host, description)
  actions.append(cancel)
  if (prompt.kind === 'host-key') {
    title.textContent = t.verify
    title.tabIndex = -1
    title.setAttribute('aria-describedby', 'host instructions fingerprint')
    description.textContent = t.guidance
    const fingerprint = element('code', 'fingerprint', `${prompt.keyType}\n${prompt.fingerprint}`)
    fingerprint.id = 'fingerprint'
    fingerprint.dir = 'ltr'
    const trust = action(t.trust, () => {
      trust.disabled = true
      send({ type: 'answer', id: prompt.id, value: true })
    }, 'primary')
    actions.append(trust)
    form.append(fingerprint, actions)
    return { form, focus: title }
  }

  title.textContent = t[prompt.kind]
  // OpenSSH's default key and password prompts repeat the localized field or the destination.
  if (prompt.kind === 'challenge') description.textContent = prompt.message
  if (prompt.kind === 'password') {
    const message = prompt.message.trim()
    const account = /^([a-z0-9_.-]+)@(.+)'s password:$/iu.exec(message)
    if (account && account[2] === prompt.host) host.textContent = `${account[1]}@${prompt.host}`
    else if (message.toLowerCase() !== 'password:' && message !== `${prompt.host}'s password:`) {
      description.textContent = message
    }
  }
  if (!description.textContent) description.remove()
  const secret = element('input')
  secret.type = 'password'
  secret.autocomplete = 'off'
  secret.spellcheck = false
  secret.maxLength = 8192
  secret.setAttribute('aria-label', t[prompt.kind])
  secret.setAttribute('aria-describedby', description.textContent ? 'host instructions' : 'host')
  const clear = (): void => { secret.value = '' }
  const text = prompt.kind === 'passphrase' ? t.unlock : t.submit
  const submit = action(text, () => {
    const value = secret.value
    secret.disabled = true
    submit.disabled = true
    send({ type: 'answer', id: prompt.id, value })
  }, 'primary')
  secret.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing && !event.repeat) submit.click()
  })
  actions.append(submit)
  form.append(secret, actions)
  return { form, focus: secret, clear }
}
