/** Owns a window's saved SSH devices, live connections and displayed workspace. */
import { deviceKey, type DeviceStore, type SavedDevice } from './device-store.ts'
import type { DeviceAction, DeviceIndicator, DevicePanel, DevicePrompt, DeviceTarget } from './ssh-device-api.ts'
import { DesktopSshError } from './ssh-backend/errors.ts'
import type { SshBrowserEndpoint, SshConfigDevice, SshDiagnostic, SshErrorCode, SshPrompt, SshStatus } from './ssh-backend/types.ts'
import { deviceError } from './ssh-device-policy.ts'

type Answer = string | boolean | undefined
type Ask = (prompt: SshPrompt, signal: AbortSignal) => Promise<Answer>
type Failure = { code: SshErrorCode; diagnostic?: SshDiagnostic }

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
  local(): void
}

interface Device {
  readonly id: number
  readonly key: string
  readonly target: DeviceTarget
  record?: SavedDevice
  session?: Session
  failure?: Failure
  timer?: ReturnType<typeof setTimeout>
  retryDelay?: number
}

interface Session {
  readonly device: Device
  readonly controller: AbortController
  backend?: Connection
  unsubscribe?: () => void
  workspace?: Workspace
  done?: Promise<void>
  reconnecting: boolean
  declined?: 'authentication-failed' | 'host-key-rejected'
}

const BACKGROUND_LIMIT = 2
const FIRST_RETRY_MS = 5000
const MAX_RETRY_MS = 60_000

function address(target: DeviceTarget): string {
  if (target.kind === 'alias') return target.alias
  const host = target.host.includes(':') && !target.host.startsWith('[') ? '[' + target.host + ']' : target.host
  const prefix = target.user ? target.user + '@' : ''
  const suffix = target.port ? ':' + String(target.port) : ''
  return prefix + host + suffix
}

function name(device: Device): string {
  return device.record?.label ?? address(device.target)
}

function requiresVerification(code: SshErrorCode | undefined): boolean {
  return code === 'authentication-failed' || code === 'host-key-rejected'
}

function transientNetworkFailure({ code, diagnostic }: Failure): boolean {
  return code === 'timeout' || code === 'disconnected' || (code === 'ssh-failed' && !!diagnostic &&
    /^OpenSSH · (?:Connection refused|Connection reset|Connection closed|Network unreachable) · /u.test(diagnostic.detail))
}

/** Keeps credentials private and publishes only the confirmed selection to the sidebar. */
export class DesktopDevices {
  private readonly entries = new Map<string, Device>()
  private nextId = 0
  private active: Session | undefined
  private pending: Session | undefined
  private retry: Device | undefined
  private failure: Failure | undefined
  private devices: readonly SshConfigDevice[] = []
  private loading = false
  private closed = false
  private promptId = 0
  private question: { session: Session; prompt: DevicePrompt; finish(value: Answer): void } | undefined
  private readonly closing = new Map<string, Promise<void>>()
  private readonly queued = new Set<Device>()
  private readonly background = new Set<Session>()
  private startup: Promise<void> | undefined
  private loadingSaved = false
  private loadFailed = false
  private readonly writeFailures = new Set<string>()
  private writes = Promise.resolve()
  private readonly shell: DeviceShell
  private readonly store?: DeviceStore

  constructor(shell: DeviceShell, store?: DeviceStore) {
    this.shell = shell
    this.store = store
  }

  /** Load saved devices and queue automatic connections after the private panel authenticates. */
  start(): Promise<void> {
    if (!this.store || this.closed) return Promise.resolve()
    return this.startup ??= this.loadSaved(this.store)
  }

  private async loadSaved(store: DeviceStore): Promise<void> {
    this.loadingSaved = true
    try {
      const records = await store.load(() => { this.loadFailed = true })
      if (this.closed) return
      for (const record of records) {
        let key: string
        try { key = deviceKey(record.target) } catch { this.loadFailed = true; continue }
        const existing = this.entries.get(key)
        if (existing?.record) continue
        const device = existing ?? this.add(record.target, key)
        device.record = record
        if (!record.autoConnect || device.session) continue
        if (!existing) this.queued.add(device)
        else if (device.failure && transientNetworkFailure(device.failure)) this.backoff(device)
      }
    } catch {
      this.loadFailed = true
    } finally {
      this.loadingSaved = false
      if (!this.closed) {
        for (const [key, device] of this.entries) {
          if (!device.record && !device.session) this.entries.delete(key)
        }
        this.shell.update()
        this.restore()
      }
    }
  }

  /** @returns Only the displayed device. An old renderer never learns the next destination. */
  indicator(): DeviceIndicator {
    const session = this.active
    if (!session) return { phase: 'local' }
    return { phase: session.reconnecting ? 'reconnecting' : 'connected', label: name(session.device) }
  }

  /** @param language - Desktop language.
   * @param dark - Current theme.
   * @returns The selector model for the private picker frame.
   */
  panel(language: 'zh' | 'en', dark: boolean): DevicePanel {
    const indicator = this.pending ? { phase: 'connecting' as const, label: name(this.pending.device) } : this.indicator()
    const saved: DevicePanel['saved'][number][] = []
    for (const device of this.entries.values()) {
      if (!device.record) continue
      const session = device.session
      const phase = session
        ? session.reconnecting ? 'reconnecting' : session.workspace ? 'connected' : 'connecting'
        : requiresVerification(device.failure?.code) ? 'auth-required' : 'offline'
      saved.push({
        id: device.id, label: name(device), address: address(device.target),
        ...(device.target.kind === 'alias' ? { alias: device.target.alias } : {}),
        active: !!session && session === this.active, autoConnect: device.record.autoConnect, phase,
        ...(device.failure ? { error: deviceError(device.failure.code, language, device.failure.diagnostic) } : {}),
      })
    }
    const storageErrors = []
    if (this.loadFailed) storageErrors.push(language === 'zh' ? '无法读取已保存的 SSH 设备。' : 'Could not load saved SSH devices.')
    if (this.writeFailures.size) storageErrors.push(language === 'zh' ? '无法保存 SSH 设备更改。' : 'Could not save SSH device changes.')
    return {
      ...indicator, language, dark, devices: this.devices, loading: this.loading, canRetry: !!this.retry, saved,
      ...(storageErrors.length ? { storageError: storageErrors.join('\n') } : {}),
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
      const devices = await this.shell.list()
      if (this.closed) return
      this.devices = devices
      if (!this.retry && this.failure?.code === 'config-read-failed') this.failure = undefined
    } catch (error) {
      if (this.closed) return
      this.devices = []
      if (!this.pending && !this.retry) this.failure = { code: 'config-read-failed', diagnostic: error instanceof DesktopSshError ? error.diagnostic : undefined }
    } finally {
      this.loading = false
      if (!this.closed) this.shell.update()
    }
  }

  /** @param action - A decoded action from the private picker. */
  async dispatch(action: DeviceAction): Promise<void> {
    if (this.closed) return
    switch (action.type) {
      case 'refresh': return this.refresh()
      case 'answer': {
        const q = this.question
        if (q && q.prompt.id === action.id && (q.prompt.kind === 'host-key') === (typeof action.value === 'boolean')) {
          q.finish(action.value)
          this.shell.update()
        }
        return
      }
      case 'connect': return this.select(action.target)
      case 'switch':
      case 'reconnect':
      case 'forget':
      case 'disconnect':
      case 'rename':
      case 'autoConnect': {
        const device = this.find(action.id)
        const record = device?.record
        if (!device || !record) return
        switch (action.type) {
          case 'switch': return this.foreground(device)
          case 'reconnect': return this.foreground(device, true)
          case 'forget': {
            this.stop(device)
            this.entries.delete(device.key)
            const removal = this.write(device)
            this.shell.update()
            return removal
          }
          case 'disconnect':
            this.stop(device)
            return this.edit(device, { ...record, autoConnect: false })
          case 'rename':
            return this.edit(device, { ...record, label: action.label.trim() || undefined })
          case 'autoConnect':
            if (record.autoConnect === action.enabled) return
            if (!action.enabled) {
              this.cancelRestore(device)
              if (device.session && device.session !== this.pending && !device.session.workspace) this.release(device.session)
            }
            const change = this.edit(device, { ...record, autoConnect: action.enabled })
            if (action.enabled && !device.session) this.queueRestore(device)
            return change
        }
      }
      case 'retry':
        if (this.retry && !this.pending && !this.question) return this.foreground(this.entries.get(this.retry.key) ?? this.retry)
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
        this.release(this.pending)
        this.question?.finish(undefined)
        this.active = undefined
        this.failure = this.retry = undefined
        this.shell.local()
        this.shell.closePanel()
        this.shell.update()
    }
  }

  /** Stop child processes and dispose loaded or in-flight views when their owner exits. */
  async dispose(): Promise<void> {
    if (!this.closed) {
      this.closed = true
      for (const device of this.entries.values()) this.stop(device)
      this.entries.clear()
      this.failure = this.retry = undefined
      this.shell.closePanel()
    }
    await Promise.all([...this.closing.values(), this.writes])
  }

  private find(id: number): Device | undefined {
    for (const device of this.entries.values()) if (device.id === id) return device
  }

  private add(target: DeviceTarget, key: string): Device {
    const device = { id: ++this.nextId, key, target }
    this.entries.set(key, device)
    return device
  }

  private edit(device: Device, record: SavedDevice): Promise<void> {
    device.record = record
    const change = this.write(device, record)
    this.shell.update()
    return change
  }

  private write(device: Device, record?: SavedDevice): Promise<void> {
    const store = this.store
    if (!store) return Promise.resolve()
    const { key, target } = device
    this.writes = this.writes.then(async () => {
      const hadFailure = this.writeFailures.has(key)
      try {
        if (record) await store.put(record)
        else await store.remove(target)
        this.writeFailures.delete(key)
      } catch {
        this.writeFailures.add(key)
      }
      if (!this.closed && hadFailure !== this.writeFailures.has(key)) this.shell.update()
    })
    return this.writes
  }

  private cancel(): void {
    if (this.pending) this.release(this.pending)
    else if (this.active?.reconnecting || (this.active && this.question?.session === this.active)) this.release(this.active)
    this.failure = this.retry = undefined
  }

  private stop(device: Device): void {
    this.cancelRestore(device)
    this.release(device.session)
    device.failure = undefined
    if (this.retry?.key === device.key) this.failure = this.retry = undefined
  }

  private release(session: Session | undefined): void {
    if (!session || session.controller.signal.aborted) return
    const device = session.device
    device.session = undefined
    // A manual attempt can finish before its saved preferences arrive.
    if (!device.record && !this.loadingSaved) this.entries.delete(device.key)
    if (session === this.active) {
      this.active = undefined
      if (!this.closed) this.shell.local()
    }
    if (session === this.pending) this.pending = undefined
    if (this.question?.session === session) this.question.finish(undefined)
    session.unsubscribe?.()
    session.controller.abort()
    session.workspace?.close()
    if (session.backend) {
      const cleanup = session.backend.disconnect().catch(() => { /* No transport diagnostics cross the UI boundary. */ })
      this.closing.set(device.key, cleanup)
      void cleanup.then(() => {
        this.closing.delete(device.key)
        this.finishRestore(session)
      })
    } else if (this.background.has(session)) queueMicrotask(() => this.finishRestore(session))
  }

  private cancelRestore(device: Device): void {
    this.queued.delete(device)
    clearTimeout(device.timer)
    device.timer = undefined
    device.retryDelay = undefined
  }

  private queueRestore(device: Device): void {
    this.queued.add(device)
    this.restore()
  }

  private restore(): void {
    if (this.closed) return
    for (const device of this.queued) {
      if (this.background.size >= BACKGROUND_LIMIT) break
      this.queued.delete(device)
      if (device.record?.autoConnect && !device.session) void this.connect(device, true)
    }
  }

  private finishRestore(session: Session): void {
    if (this.background.delete(session)) this.restore()
  }

  private backoff(device: Device): void {
    const wait = device.retryDelay ?? FIRST_RETRY_MS
    device.retryDelay = Math.min(wait * 2, MAX_RETRY_MS)
    device.timer = setTimeout(() => {
      device.timer = undefined
      this.queueRestore(device)
    }, wait)
    device.timer.unref()
  }

  private ask(session: Session, challenge: SshPrompt, signal: AbortSignal): Promise<Answer> {
    if (this.closed || signal.aborted || session.controller.signal.aborted) return Promise.resolve(undefined)
    if ((this.pending ?? this.active) !== session || this.question) {
      session.declined ??= challenge.kind === 'host-key' ? 'host-key-rejected' : 'authentication-failed'
      return Promise.resolve(undefined)
    }
    return new Promise((resolve) => {
      const prompt = { ...challenge, id: ++this.promptId }
      const abort = (): void => {
        finish(undefined)
        if (!this.closed) this.shell.update()
      }
      const finish = (value: Answer): void => {
        signal.removeEventListener('abort', abort)
        this.question = undefined
        resolve(value)
      }
      this.question = { session, prompt, finish }
      signal.addEventListener('abort', abort, { once: true })
      this.shell.showPanel()
      this.shell.update()
    })
  }

  private failed(session: Session, code: SshErrorCode, diagnostic?: SshDiagnostic): void {
    if (session.controller.signal.aborted) return
    const device = session.device
    const foreground = (this.pending ?? this.active) === session
    const failure = session.declined && (code === 'cancelled' || code === 'ssh-failed' || transientNetworkFailure({ code, diagnostic }))
      ? { code: session.declined } : { code, diagnostic }
    this.release(session)
    if (this.closed) return
    if (failure.code !== 'cancelled') {
      device.failure = failure
      if (device.record?.autoConnect && transientNetworkFailure(failure)) this.backoff(device)
      if (foreground) {
        this.failure = failure
        this.retry = device
        this.shell.showPanel()
      }
    }
    this.shell.update()
  }

  private select(target: DeviceTarget): Promise<void> | void {
    if (this.pending || this.question) return
    let key: string
    try { key = deviceKey(target) } catch { return this.invalidTarget() }
    const existing = this.entries.get(key)
    if (existing) return this.foreground(existing)
    if (target.kind === 'alias' && !this.devices.some(device => device.alias === target.alias)) return this.invalidTarget()
    return this.foreground(this.add(target, key))
  }

  private invalidTarget(): void {
    this.failure = { code: 'invalid-target' }
    this.retry = undefined
    this.shell.update()
  }

  private foreground(device: Device, rebuild = false): Promise<void> | void {
    const session = device.session
    this.cancelRestore(device)
    if (!rebuild && session && !session.declined) {
      if (session.workspace) {
        this.show(session)
        return
      }
      if (this.pending !== session) {
        this.release(this.pending)
        this.question?.finish(undefined)
        this.failure = this.retry = undefined
        this.pending = session
        this.shell.update()
      }
      return session.done
    }
    this.release(this.pending)
    this.release(device.session)
    this.question?.finish(undefined)
    this.failure = this.retry = undefined
    this.entries.set(device.key, device)
    return this.connect(device, false)
  }

  private show(session: Session): void {
    if (this.pending !== session) this.release(this.pending)
    this.pending = undefined
    if (this.question?.session !== session) this.question?.finish(undefined)
    this.failure = this.retry = undefined
    if (session !== this.active) {
      this.active = session
      session.workspace?.show()
    }
    if (!this.question) this.shell.closePanel()
    this.shell.update()
  }

  private connect(device: Device, background: boolean): Promise<void> {
    const session: Session = { device, controller: new AbortController(), reconnecting: false }
    device.failure = undefined
    device.session = session
    if (background) this.background.add(session)
    else this.pending = session
    this.shell.update()
    return session.done = this.open(session)
  }

  private async open(session: Session): Promise<void> {
    const { device, controller } = session
    try {
      const cleanup = this.closing.get(device.key)
      if (cleanup) await cleanup
      if (controller.signal.aborted) return
      const backend = this.shell.create((question, signal) => this.ask(session, question, signal))
      session.backend = backend
      const unsubscribe = backend.subscribe(status => this.status(session, status))
      if (controller.signal.aborted) { unsubscribe(); return }
      session.unsubscribe = unsubscribe
      const endpoint = await backend.connect(device.target, controller.signal)
      session.declined = undefined
      if (this.loadingSaved) await this.startup
      if (controller.signal.aborted) return
      const workspace = await this.shell.workspace(endpoint, controller.signal, () => this.failed(session, 'remote-dsh-unavailable'))
      if (controller.signal.aborted) { workspace.close(); return }
      session.workspace = workspace
      device.retryDelay = undefined
      const change = this.recordConnection(device)
      if (this.pending === session) this.show(session)
      else {
        if (this.retry?.key === device.key) this.failure = this.retry = undefined
        this.shell.update()
      }
      this.finishRestore(session)
      await change
    } catch (error) {
      if (error instanceof DesktopSshError) this.failed(session, error.code, error.diagnostic)
      else this.failed(session, 'remote-dsh-unavailable')
    }
  }

  private recordConnection(device: Device): Promise<void> {
    const record = { target: device.target, autoConnect: true, ...device.record, lastConnectedAt: Date.now() }
    device.record = record
    return this.write(device, record)
  }

  private status(session: Session, status: SshStatus): void {
    if (session.controller.signal.aborted) return
    if (status.phase === 'error') { this.failed(session, status.code, status.diagnostic); return }
    if (status.phase === 'disconnected') {
      // The subscription reports the backend's idle state before connect starts.
      if (session.unsubscribe) this.failed(session, 'disconnected')
      return
    }
    if (status.phase === 'connected') session.declined = undefined
    const reconnecting = status.phase === 'reconnecting'
    if (session.reconnecting !== reconnecting) {
      session.reconnecting = reconnecting
      if (session.workspace) {
        if (status.phase === 'connected') void this.recordConnection(session.device)
        this.shell.update()
      }
    }
  }
}
