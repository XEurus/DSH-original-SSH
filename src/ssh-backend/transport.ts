/** One system OpenSSH process with a private HTTP/2 carrier on its standard streams. */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { connect, type ClientHttp2Session } from 'node:http2'
import { Duplex } from 'node:stream'
import { startAskpass, type AskpassOptions } from './askpass.ts'
import { DesktopSshError } from './errors.ts'
import { remotePayload, type RemoteReady } from './remote.ts'

const BOOT = "const s=process.stdin;let b=Buffer.alloc(0);s.on('data',function f(c){b=Buffer.concat([b,c]);const i=b.indexOf(0);if(i<0)return;s.pause();s.removeListener('data',f);if(i+1<b.length)s.unshift(b.subarray(i+1));eval(b.toString('utf8',0,i))})"
const PORTABLE_BOOT = `node -e "${BOOT}"`
const LOGIN_SHELL_BOOT = `for d in "$HOME/.volta/bin" "$HOME/.local/bin" "$HOME/.nvm/versions/node/"*/bin "$HOME/.local/share/fnm/node-versions/"*/installation/bin /usr/local/bin /opt/homebrew/bin; do [ ! -x "$d/node" ] || DSH_DESKTOP_NODE="$d/node"; done; if [ -n "$DSH_DESKTOP_NODE" ]; then exec "$DSH_DESKTOP_NODE" -e "${BOOT}"; fi; exit 127`

/** Main-owned stream factory for one verified DSH host. */
export interface SshTransport {
  readonly authority: string
  readonly cookie: string
  readonly closed: Promise<void>
  open(signal?: AbortSignal): Promise<Duplex>
  close(): Promise<void>
}

interface ConnectOptions extends AskpassOptions {
  sshPath?: string
  configPath: string
  destination: string
  options: readonly string[]
}

function exitError(stderr: string, exitCode: number | null): DesktopSshError {
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|POSSIBLE DNS SPOOFING DETECTED|REVOKED HOST KEY DETECTED/u.test(stderr)) {
    return new DesktopSshError('host-key-changed')
  }
  if (/Host key verification failed/u.test(stderr)) return new DesktopSshError('host-key-rejected')
  if (/Permission denied|Too many authentication failures/u.test(stderr)) return new DesktopSshError('authentication-failed')
  if (/Connection timed out|Operation timed out/u.test(stderr)) return new DesktopSshError('timeout')
  if (exitCode === 127 || /node.*(?:not found|not recognized)/iu.test(stderr)) return new DesktopSshError('remote-node-not-found')
  return new DesktopSshError('ssh-failed')
}

function stopProcess(child: ChildProcess, signal: NodeJS.Signals) {
  if (child.pid === undefined) return
  if (process.platform === 'win32') {
    if (child.exitCode !== null || child.signalCode !== null) return
    const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
    killer.once('error', () => child.kill(signal))
    killer.once('exit', (code) => { if (code !== 0) child.kill(signal) })
    return
  }
  try {
    process.kill(-child.pid, signal)
  } catch (_processExited) {
    // The SSH process group can exit before signal delivery.
  }
}

function remoteReady(value: unknown): RemoteReady {
  if (typeof value !== 'object' || value === null) throw new DesktopSshError('remote-dsh-unavailable')
  if ('error' in value) {
    switch (value.error) {
      case 'remote-dsh-not-found':
      case 'remote-dsh-start-failed':
      case 'remote-dsh-unavailable': return { error: value.error }
    }
  }
  if ('port' in value && typeof value.port === 'number' && Number.isInteger(value.port) && value.port > 0 && value.port <= 65535
    && 'cookie' in value && typeof value.cookie === 'string' && /^dsh-auth-[a-z0-9_-]{1,128}=[a-z0-9_.~-]{1,4096}$/iu.test(value.cookie)) {
    return { port: value.port, cookie: value.cookie }
  }
  throw new DesktopSshError('remote-dsh-unavailable')
}

async function describeRemote(client: ClientHttp2Session, signal: AbortSignal): Promise<RemoteReady> {
  const stream = client.request({ ':method': 'GET', ':path': '/ready' }, { signal, endStream: true })
  return new Promise<RemoteReady>((resolve, reject) => {
    const chunks: Buffer[] = []
    let bytes = 0
    stream.once('response', (headers) => {
      if (headers[':status'] !== 200) stream.destroy(new DesktopSshError('remote-dsh-unavailable'))
    })
    stream.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > 8192) stream.destroy(new DesktopSshError('remote-dsh-unavailable'))
      else chunks.push(chunk)
    })
    stream.once('end', () => {
      try {
        resolve(remoteReady(JSON.parse(Buffer.concat(chunks).toString())))
      } catch (_invalidResponse) {
        reject(new DesktopSshError('remote-dsh-unavailable'))
      }
    })
    stream.once('error', reject)
    stream.once('close', () => { reject(new DesktopSshError('disconnected')) })
  })
}

async function start(options: ConnectOptions, command: string, signal: AbortSignal): Promise<SshTransport> {
  signal.throwIfAborted()
  const askpass = await startAskpass(options, options.destination, signal)
  try {
    signal.throwIfAborted()
  } catch (error) {
    await askpass.close()
    throw error
  }
  const marker = Buffer.from('DSH-SSH-' + randomBytes(16).toString('hex') + '\n')
  const args = ['-F', options.configPath, '-T', '-oClearAllForwardings=yes', '-oEscapeChar=none', '-oConnectTimeout=12',
    '-oServerAliveInterval=10', '-oServerAliveCountMax=2', '-oNumberOfPasswordPrompts=2',
    ...options.options, '--', options.destination, command]
  const child = spawn(options.sshPath ?? (process.platform === 'win32' ? 'ssh.exe' : 'ssh'), args, {
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32',
    env: { ...process.env, LC_ALL: 'C', LANG: 'C', ...askpass.env },
  })
  const died = once(child, 'close').then(() => undefined, () => undefined)
  child.once('exit', () => {
    if (process.platform !== 'win32') stopProcess(child, 'SIGTERM')
  })
  let stderr = ''
  let endFailure: DesktopSshError | undefined
  let client: ClientHttp2Session | undefined
  let closing: Promise<void> | undefined
  function close() {
    closing ??= (async () => {
      signal.removeEventListener('abort', cancel)
      client?.destroy()
      child.stdin.destroy()
      stopProcess(child, 'SIGTERM')
      const escalation = setTimeout(() => { stopProcess(child, 'SIGKILL') }, 1500)
      const release = setTimeout(() => {
        child.stdout.destroy()
        child.stderr.destroy()
      }, 3000)
      escalation.unref()
      release.unref()
      await Promise.all([died, askpass.close()])
      clearTimeout(escalation)
      clearTimeout(release)
    })()
    return closing
  }
  function cancel() { void close() }
  signal.addEventListener('abort', cancel, { once: true })
  child.stdin.on('error', () => child.stdin.destroy())
  child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-16_384) })
  const closed = new Promise<void>((resolve) => {
    child.once('close', (exitCode) => {
      endFailure ??= exitError(stderr, exitCode)
      stderr = ''
      resolve()
    })
    child.once('error', (error: NodeJS.ErrnoException) => {
      endFailure ??= new DesktopSshError(error.code === 'ENOENT' ? 'ssh-not-found' : 'ssh-failed')
      resolve()
    })
  })
  const ended = () => closed.then(() => { throw endFailure ?? new DesktopSshError('disconnected') })
  try {
    await Promise.race([ended(), new Promise<void>((resolve, reject) => {
      let bytes = Buffer.alloc(0)
      child.stdout.on('data', function scan(chunk: Buffer) {
        bytes = Buffer.concat([bytes, chunk])
        const index = bytes.indexOf(marker)
        if (index !== -1) {
          child.stdout.pause()
          child.stdout.removeListener('data', scan)
          const remaining = bytes.subarray(index + marker.length)
          if (remaining.length > 0) child.stdout.unshift(remaining)
          resolve()
        } else if (bytes.length > 65536) {
          child.stdout.removeListener('data', scan)
          reject(new DesktopSshError('ssh-failed'))
        }
      })
      child.stdin.write(remotePayload(marker.toString()))
    })])
    const socket = Duplex.from({ readable: child.stdout, writable: child.stdin })
    const session = connect('http://dsh', { createConnection: () => socket })
    client = session
    session.on('error', () => { session.destroy() })
    const sessionClosed = once(session, 'close').then(() => undefined, () => undefined)
    const ready = await Promise.race([describeRemote(session, signal), ended()])
    if ('error' in ready) throw new DesktopSshError(ready.error)
    await askpass.close()
    return {
      authority: `127.0.0.1:${ready.port}`,
      cookie: ready.cookie,
      closed: Promise.race([closed, sessionClosed]),
      async open(requestSignal) {
        if (session.destroyed || session.closed || signal.aborted) throw new DesktopSshError('disconnected')
        const deadline = AbortSignal.timeout(7000)
        const openSignal = requestSignal === undefined ? deadline : AbortSignal.any([requestSignal, deadline])
        const stream = session.request({ ':method': 'CONNECT', ':authority': 'dsh' })
        stream.on('error', () => { stream.destroy() })
        try {
          const args: readonly unknown[] = await once(stream, 'response', { signal: openSignal })
          const headers = args[0]
          if (headers === null || typeof headers !== 'object' || !(':status' in headers) || headers[':status'] !== 200) {
            throw new DesktopSshError('remote-dsh-unavailable')
          }
          return stream
        } catch (error) {
          stream.destroy()
          if (error instanceof DesktopSshError && error.code === 'remote-dsh-unavailable') session.destroy()
          throw error
        }
      },
      close,
    }
  } catch (error) {
    await close()
    signal.throwIfAborted()
    if (error instanceof DesktopSshError) throw error
    throw new DesktopSshError('ssh-failed')
  }
}

/** Open the selected destination with system OpenSSH, using Node already present on the device.
 * @param options - Validated OpenSSH invocation and trusted askpass options.
 * @param signal - Connection deadline or cancellation while opening.
 * @returns The authenticated private stream factory.
 */
export async function connectTransport(options: ConnectOptions, signal: AbortSignal): Promise<SshTransport> {
  try {
    return await start(options, PORTABLE_BOOT, signal)
  } catch (error) {
    if (!(error instanceof DesktopSshError) || error.code !== 'remote-node-not-found') throw error
    return start(options, LOGIN_SHELL_BOOT, signal)
  }
}
