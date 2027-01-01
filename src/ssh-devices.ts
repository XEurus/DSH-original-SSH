/** Owns one displayed workspace and at most one replacement until the replacement has loaded. */
import type { DeviceAction, DeviceIndicator, DevicePanel, DevicePrompt, DeviceTarget } from './ssh-device-api.ts'
import { DesktopSshError } from './ssh-backend/errors.ts'
import type { SshBrowserEndpoint, SshConfigDevice, SshDiagnostic, SshErrorCode, SshPrompt, SshStatus } from './ssh-backend/types.ts'
import { deviceError } from './ssh-device-policy.ts'

type Answer = string | boolean | undefined
type Ask = (prompt: SshPrompt, signal: AbortSignal) => Promise<Answer>

interface Connection {
  connect(target: DeviceTarget, signal: AbortSignal): Promise<SshBrowserEndpoint>
  disconnect(): Promise<void>
  subscribe(listener: (status: SshStatus) => void): () => void
}

interface Workspace {
  show(): void
  close(): void
}

interface DeviceShell {
  list(): Promise<readonly SshConfigDevice[]>
  create(ask: Ask): Connection
  workspace(endpoint: SshBrowserEndpoint, signal: AbortSignal, gone: () => void): Promise<Workspace>
  update(): void
  showPanel(): void
  closePanel(): void
}

interface Device {
  readonly target: DeviceTarget
  readonly controller: AbortController
  readonly backend: Connection
  unsubscribe?: () => void
  workspace?: Workspace
  reconnecting: boolean
}

function name(target: DeviceTarget): string {
  if (target.kind === 'alias') return target.alias
  const host = target.host.includes(':') && !target.host.startsWith('[') ? '[' + target.host + ']' : target.host
  const prefix = target.user ? target.user + '@' : ''
  const suffix = target.port ? ':' + String(target.port) : ''
  return prefix + host + suffix
}

/** Keeps credentials private and publishes only the confirmed selection to the sidebar. */
export class DesktopDevices {
  private active: Device | undefined
  private pending: Device | undefined
  private retry: DeviceTarget | undefined
  private failure: { code: SshErrorCode; diagnostic?: SshDiagnostic } | undefined
  private devices: readonly SshConfigDevice[] = []
  private loading = false
  private closed = false
  private promptId = 0
  private question: { device: Device; prompt: DevicePrompt; finish(value: Answer): void } | undefined
  private readonly closing = new Set<Promise<void>>()

  private readonly shell: DeviceShell

  constructor(shell: DeviceShell) { this.shell = shell }

  /** @returns Only the displayed device. An old renderer never learns the next destination. */
  indicator(): DeviceIndicator {
    const device = this.active
    if (!device) return { phase: 'local' }
    return { phase: device.reconnecting ? 'reconnecting' : 'connected', label: name(device.target) }
  }

  /** @param language - Desktop language.
   * @param dark - Current theme.
   * @returns The selector model for the private picker frame.
   */
  panel(language: 'zh' | 'en', dark: boolean): DevicePanel {
    const indicator = this.pending ? { phase: 'connecting' as const, label: name(this.pending.target) } : this.indicator()
    return {
      ...indicator, language, dark, devices: this.devices, loading: this.loading, canRetry: !!this.retry,
      ...(this.retry ? { retryLabel: name(this.retry) } : {}),
      ...(this.failure ? { error: deviceError(this.failure.code, language, this.failure.diagnostic) } : {}),
      ...(this.question ? { prompt: this.question.prompt } : {}),
    }
  }

  /** Refresh aliases only on explicit local demand. */
  async refresh(): Promise<void> {
    if (this.closed || this.loading) return
    this.loading = true
    this.shell.update()
    try {
      this.devices = await this.shell.list()
      if (!this.retry && this.failure?.code === 'config-read-failed') this.failure = undefined
    } catch (error) {
      this.devices = []
      if (!this.pending && !this.retry) this.failure = { code: 'config-read-failed', diagnostic: error instanceof DesktopSshError ? error.diagnostic : undefined }
    } finally {
      this.loading = false
      this.shell.update()
    }
  }

  /** @param action - A decoded action from the private picker.
   * @returns Completion of a switch, if requested.
   */
  async dispatch(action: DeviceAction): Promise<void> {
    if (this.closed) return
    switch (action.type) {
      case 'refresh': return this.refresh()
      case 'answer': {
        const q = this.question
        if (q && q.prompt.id === action.id && (q.prompt.kind === 'host-key') === (typeof action.value === 'boolean')) {
          q.finish(action.value)
        }
        return
      }
      case 'connect':
        if (this.pending || this.question) return
        if (this.active && name(this.active.target) === name(action.target) && this.active.target.kind === action.target.kind) return
        if (action.target.kind === 'alias') {
          const alias = action.target.alias
          if (!this.devices.some(device => device.alias === alias)) {
            this.failure = { code: 'invalid-target' }
            this.shell.update()
            return
          }
        }
        return this.connect(action.target)
      case 'retry':
        if (this.retry && !this.pending && !this.question) await this.connect(this.retry)
        return
      case 'close':
        if (this.pending || this.question) this.cancel()
        this.shell.closePanel()
        this.shell.update()
        return
      case 'cancel':
        this.cancel()
        this.shell.update()
        return
      case 'local':
        this.cancel()
        this.release(this.active)
        this.shell.closePanel()
        this.shell.update()
    }
  }

  /** Stop the child processes and dispose loaded or in-flight views when their owner exits. */
  async dispose(): Promise<void> {
    this.closed = true
    this.release(this.pending)
    this.release(this.active)
    this.shell.closePanel()
    await Promise.all(this.closing)
  }

  private cancel(): void {
    if (this.pending) this.release(this.pending)
    else if (this.active?.reconnecting || this.question?.device === this.active) this.release(this.active)
    this.failure = this.retry = undefined
  }

  private release(device: Device | undefined): void {
    if (!device || device.controller.signal.aborted) return
    if (device === this.active) this.active = undefined
    if (device === this.pending) this.pending = undefined
    device.unsubscribe?.()
    device.controller.abort()
    if (this.question?.device === device) this.question.finish(undefined)
    device.workspace?.close()
    const cleanup = device.backend.disconnect().catch(() => { /* No transport diagnostics cross the UI boundary. */ })
    this.closing.add(cleanup)
    void cleanup.then(() => this.closing.delete(cleanup))
  }

  private ask(device: Device, challenge: SshPrompt, signal: AbortSignal): Promise<Answer> {
    if (this.closed || signal.aborted || device.controller.signal.aborted || this.question || (this.pending ?? this.active) !== device) {
      return Promise.resolve(undefined)
    }
    return new Promise((resolve) => {
      const prompt = { ...challenge, id: ++this.promptId }
      const abort = (): void => { finish(undefined) }
      const finish = (value: Answer): void => {
        signal.removeEventListener('abort', abort)
        if (this.question?.prompt.id !== prompt.id) return
        this.question = undefined
        resolve(value)
        if (!this.closed) this.shell.update()
      }
      this.question = { device, prompt, finish }
      signal.addEventListener('abort', abort, { once: true })
      this.shell.showPanel()
      this.shell.update()
    })
  }

  private failed(device: Device, code: SshErrorCode, diagnostic?: SshDiagnostic): void {
    if (device.controller.signal.aborted) return
    this.release(device)
    if (this.closed) return
    if (this.pending) { this.shell.update(); return }
    if (code !== 'cancelled') {
      this.failure = { code, diagnostic }
      this.retry = device.target
      this.shell.showPanel()
    }
    this.shell.update()
  }

  private async connect(target: DeviceTarget): Promise<void> {
    const controller = new AbortController()
    const backend = this.shell.create((question, signal) => this.ask(device, question, signal))
    const device: Device = { target, backend, controller, reconnecting: false }
    this.failure = this.retry = undefined
    this.pending = device
    device.unsubscribe = backend.subscribe((status) => {
      if (device.controller.signal.aborted) return
      if (status.phase === 'error') { this.failed(device, status.code, status.diagnostic); return }
      if (device !== this.active) return
      if (status.phase === 'disconnected') { this.failed(device, 'disconnected'); return }
      device.reconnecting = status.phase === 'reconnecting'
      this.shell.update()
    })
    this.shell.update()
    try {
      const endpoint = await backend.connect(target, controller.signal)
      if (this.pending !== device) return
      const workspace = await this.shell.workspace(endpoint, controller.signal, () => { this.failed(device, 'remote-dsh-unavailable') })
      if (this.pending !== device) { workspace.close(); return }
      device.workspace = workspace
      workspace.show()
      const previous = this.active
      this.active = device
      this.pending = undefined
      this.release(previous)
      this.shell.closePanel()
      this.shell.update()
    } catch (error) {
      if (error instanceof DesktopSshError) this.failed(device, error.code, error.diagnostic)
      else this.failed(device, 'remote-dsh-unavailable')
    }
  }
}
