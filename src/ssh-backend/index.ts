import { stageError } from './diagnostics.ts'
/** Main-process service for choosing, connecting and disconnecting a Desktop SSH device. */
import { setTimeout as delay } from 'node:timers/promises'
import type { AskpassOptions } from './askpass.ts'
import { listConfigDevices, prepareConnectionConfig, resolveTarget } from './config.ts'
import { DesktopSshError } from './errors.ts'
import { openGateway } from './gateway.ts'
import { connectTransport, type SshTransport } from './transport.ts'
import type { SshBrowserEndpoint, SshConfigDevice, SshStatus, SshTarget } from './types.ts'

export { DesktopSshError } from './errors.ts'
export type { SshBrowserEndpoint, SshConfigDevice, SshErrorCode, SshPrompt, SshStatus, SshTarget } from './types.ts'

/** Main process paths and local handling of OpenSSH prompts. */
export interface DesktopSshBackendOptions extends AskpassOptions {
  readonly sshPath?: string
  readonly sshConfigPath?: string
}

const ATTEMPT_MS = 145_000
const RECONNECT_DELAYS_MS = [500, 1500, 4000] as const
const RETRYABLE = new Set(['ssh-failed', 'timeout', 'remote-dsh-unavailable', 'disconnected'])

interface Connection {
  readonly lifetime: AbortController
  readonly browser: PromiseWithResolvers<SshBrowserEndpoint>
  done: Promise<void>
}

/** Owns a selected SSH device and its capability-protected local Web gateway. */
export class DesktopSshBackend {
  private active: Connection | undefined
  private status: SshStatus = { phase: 'disconnected' }
  private readonly listeners = new Set<(status: SshStatus) => void>()

  constructor(private readonly options: DesktopSshBackendOptions = {}) {}

  /** Read the current SSH configuration. Each call reflects changes to Include files.
   * @returns The concrete device aliases.
   */
  listDevices(): Promise<readonly SshConfigDevice[]> {
    return listConfigDevices(this.options.sshConfigPath)
  }

  /** Observe the main-process status and every subsequent transition.
   * @param listener - Receives the current status immediately and then each change.
   * @returns Unsubscribe function.
   */
  subscribe(listener: (status: SshStatus) => void): () => void {
    this.listeners.add(listener)
    listener(this.status)
    return () => { this.listeners.delete(listener) }
  }

  /** Connect the target selected by the local user. A new request replaces the previous session.
   * @param target - Selected alias or manual SSH address.
   * @param signal - Optional cancellation signal for the initial connection.
   * @returns Stable browser origin and a one-time iframe launch address.
   */
  connect(target: SshTarget, signal?: AbortSignal): Promise<SshBrowserEndpoint> {
    const previous = this.active
    const connection = { lifetime: new AbortController(), browser: Promise.withResolvers<SshBrowserEndpoint>(), done: Promise.resolve() }
    this.active = connection
    const cancel = () => { connection.lifetime.abort(new DesktopSshError('cancelled')) }
    previous?.lifetime.abort(new DesktopSshError('cancelled'))
    if (signal?.aborted) cancel()
    else signal?.addEventListener('abort', cancel, { once: true })
    connection.done = this.run(connection, previous?.done, target, () => signal?.removeEventListener('abort', cancel))
    return connection.browser.promise
  }

  /** Stop authentication, SSH, Web channels and the local gateway. User services on the device keep running. */
  async disconnect(): Promise<void> {
    const connection = this.active
    if (connection === undefined) {
      if (this.status.phase !== 'disconnected') this.emit({ phase: 'disconnected' })
      return
    }
    connection.lifetime.abort(new DesktopSshError('cancelled'))
    await connection.done
  }

  private emit(status: SshStatus) {
    this.status = status
    for (const listener of this.listeners) {
      try {
        listener(status)
      } catch (_observerFailed) {
        // A UI observer cannot take ownership of SSH process teardown.
      }
    }
  }

  private async run(connection: Connection, previous: Promise<void> | undefined, target: SshTarget, initialFinished: () => void) {
    const lifetime = connection.lifetime.signal
    let configuration: Awaited<ReturnType<typeof prepareConnectionConfig>> | undefined
    let gateway: Awaited<ReturnType<typeof openGateway>> | undefined
    let transport: SshTransport | undefined
    let failure: DesktopSshError | undefined
    const publish = (status: SshStatus) => { if (this.active === connection) this.emit(status) }
    publish({ phase: 'connecting' })
    try {
      await previous
      lifetime.throwIfAborted()
      const devices = target.kind === 'alias' ? await this.listDevices() : []
      const selection = resolveTarget(target, devices)
      configuration = await prepareConnectionConfig(this.options.sshConfigPath)
      if (target.kind === 'alias') resolveTarget(target, await listConfigDevices(configuration.path))
      lifetime.throwIfAborted()
      const configPath = configuration.path
      const attempt = async () => {
        const timer = new AbortController()
        const limit = setTimeout(() => { timer.abort(new DesktopSshError('timeout', { zh: '等待 SSH 认证或远端引擎启动超时', en: 'Timed out waiting for SSH authentication or remote startup.', detail: 'SSH timeout · ' + ATTEMPT_MS / 1000 + ' s' })) }, ATTEMPT_MS)
        limit.unref()
        try {
          return await connectTransport({ ...this.options, configPath, ...selection }, AbortSignal.any([lifetime, timer.signal]))
        } finally {
          clearTimeout(limit)
        }
      }
      gateway = await openGateway().catch(error => { throw stageError('gateway', error) })
      transport = await attempt()
      lifetime.throwIfAborted()
      gateway.attach(transport)
      initialFinished()
      connection.browser.resolve(gateway.endpoint)
      publish({ phase: 'connected' })

      while (true) {
        await transport.closed
        gateway.attach(undefined)
        await transport.close()
        lifetime.throwIfAborted()
        publish({ phase: 'reconnecting' })
        transport = undefined
        for (const wait of RECONNECT_DELAYS_MS) {
          await delay(wait, undefined, { signal: lifetime })
          try {
            transport = await attempt()
            break
          } catch (error) {
            if (!(error instanceof DesktopSshError) || !RETRYABLE.has(error.code)) throw error
            failure = error
          }
        }
        if (transport === undefined) throw failure ?? new DesktopSshError('disconnected')
        lifetime.throwIfAborted()
        gateway.attach(transport)
        publish({ phase: 'connected' })
      }
    } catch (error) {
      failure = lifetime.aborted ? new DesktopSshError('cancelled')
        : error instanceof DesktopSshError ? error : stageError('setup', error)
      connection.browser.reject(failure)
    } finally {
      initialFinished()
      await Promise.all([gateway?.close(), transport?.close()])
      await configuration?.close()
      if (this.active === connection) {
        this.active = undefined
        if (lifetime.aborted || failure === undefined) this.emit({ phase: 'disconnected' })
        else this.emit({ phase: 'error', code: failure.code, diagnostic: failure.diagnostic })
      }
    }
  }
}
