/** Self-contained Node program sent over an authenticated SSH exec stream. */

/** Remote status records read exclusively by Electron Main. */
export type RemoteReady = { port: number; cookie: string }
  | { error: 'remote-dsh-not-found' | 'remote-dsh-start-failed' | 'remote-dsh-unavailable' }

interface RemoteModules {
  'node:child_process': typeof import('node:child_process')
  'node:fs/promises': typeof import('node:fs/promises')
  'node:fs': typeof import('node:fs')
  'node:http': typeof import('node:http')
  'node:http2': typeof import('node:http2')
  'node:net': typeof import('node:net')
  'node:path': typeof import('node:path')
  'node:os': typeof import('node:os')
  'node:stream': typeof import('node:stream')
  'node:timers/promises': typeof import('node:timers/promises')
}

// Keep this function self-contained. SSH sends its JavaScript to Node without any files or workspace dependencies.
function remoteProgram(load: <K extends keyof RemoteModules>(name: K) => RemoteModules[K], role: 'relay' | 'manager', marker: string) {
  const cp = load('node:child_process')
  const fs = load('node:fs/promises')
  const { constants } = load('node:fs')
  const http = load('node:http')
  const h2 = load('node:http2')
  const net = load('node:net')
  const path = load('node:path')
  const { homedir } = load('node:os')
  const { Duplex } = load('node:stream')
  const { setTimeout: sleep } = load('node:timers/promises')
  const home = homedir()
  const state = path.join(home, '.dsh-desktop-remote')
  const socketPath = path.join(state, 'control.sock')
  const uid = process.getuid?.()
  const windows = process.platform === 'win32'
  const unavailable: RemoteReady = { error: 'remote-dsh-unavailable' }
  type Endpoint = { port: number; token: string }
  type ActiveEndpoint = Endpoint & { cookie?: string }
  type Reply = { status: number | undefined; cookies: string[]; body: Buffer }

  function readReply(options: import('node:http').RequestOptions, readBody = false): Promise<Reply | undefined> {
    return new Promise((resolve) => {
      const request = http.request({ ...options, agent: false, signal: AbortSignal.timeout(4_000) }, (response) => {
        const result = { status: response.statusCode, cookies: response.headers['set-cookie'] ?? [], body: Buffer.alloc(0) }
        if (!readBody) {
          response.destroy()
          resolve(result)
          return
        }
        const chunks: Buffer[] = []
        let length = 0
        response.on('data', (chunk: Buffer) => {
          length += chunk.length
          if (length > 8192) response.destroy()
          else chunks.push(chunk)
        })
        response.once('end', () => { resolve({ ...result, body: Buffer.concat(chunks) }) })
        response.once('close', () => { resolve(undefined) })
        response.once('error', () => { resolve(undefined) })
      })
      request.once('error', () => { resolve(undefined) })
      request.end()
    })
  }

  function launchUrl(output: string): Endpoint | undefined {
    const matches = output.matchAll(/(?:^|\n)dsh web:\s+(http:\/\/127\.0\.0\.1:[0-9]+\/\?token=[a-zA-Z0-9_-]{8,512})(?=\s|$)/gu)
    const latest = [...matches].at(-1)?.[1]
    if (latest === undefined) return undefined
    const result = URL.parse(latest)
    if (result === null) return undefined
    const port = Number(result.port || 80)
    const token = result.searchParams.get('token')
    if (port > 0 && port <= 65535 && token !== null) return { port, token }
  }

  async function login(endpoint: ActiveEndpoint): Promise<RemoteReady | undefined> {
    const { port, token, cookie } = endpoint
    const host = '127.0.0.1'
    if (cookie !== undefined) {
      const current = await readReply({ host, port, path: '/', headers: { cookie } })
      if (current?.status === 200) return { port, cookie }
    }
    const response = await readReply({ host, port, path: '/?token=' + encodeURIComponent(token) })
    if (response?.status !== 302 && response?.status !== 303) return undefined
    const next = response.cookies.map(value => value.split(';', 1)[0]).find(value =>
      value !== undefined && /^dsh-auth-[a-z0-9_-]{1,128}=[a-z0-9_.~-]{1,4096}$/iu.test(value))
    if (next === undefined) return undefined
    const index = await readReply({ host, port, path: '/', headers: { cookie: next } })
    if (index?.status !== 200) return undefined
    endpoint.cookie = next
    return { port, cookie: next }
  }

  async function tail(file: string, limit: number): Promise<string | undefined> {
    const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    const handle = await fs.open(file, flags).catch(() => undefined)
    if (handle === undefined) return undefined
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || (uid !== undefined && (stat.uid !== uid || (stat.mode & 0o022) !== 0))) return undefined
      const bytes = Buffer.alloc(Math.min(limit, stat.size))
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, stat.size - bytes.length)
      return bytes.subarray(0, bytesRead).toString()
    } finally {
      await handle.close()
    }
  }

  async function findGo(): Promise<RemoteReady | undefined> {
    let unavailableLiveInstance = false
    for (const directory of [path.join(home, '.dsh-app-remote'), path.join(home, '.dsh-go', 'agents', 'dsh')]) {
      const stat = await fs.lstat(directory).catch(() => undefined)
      if (!stat?.isDirectory() || (uid !== undefined && (stat.uid !== uid || (stat.mode & 0o022) !== 0))) continue
      const pidText = (await tail(path.join(directory, 'web.pid'), 96))?.trim() ?? ''
      if (!/^[1-9][0-9]{0,9}$/u.test(pidText)) continue
      const pid = Number(pidText)
      if (pid > 2147483647) continue
      try {
        process.kill(pid, 0)
      } catch (_missingProcess) {
        continue
      }
      const launch = launchUrl(await tail(path.join(directory, 'web.log'), 512 * 1024) ?? '')
      if (launch === undefined) continue
      const endpoint = await login(launch)
      if (endpoint !== undefined) return endpoint
      unavailableLiveInstance = true
    }
    return unavailableLiveInstance ? unavailable : undefined
  }

  async function findDsh(): Promise<string | undefined> {
    const paths = [path.dirname(process.execPath), ...(process.env.PATH ?? '').split(path.delimiter),
      path.join(home, '.local', 'bin'), path.join(home, '.npm-global', 'bin'), path.join(home, '.npm', 'bin'),
      path.join(home, '.volta', 'bin'), path.join(home, '.bun', 'bin'), path.join(home, '.local', 'share', 'pnpm'),
      path.join(home, 'Library', 'pnpm'), '/usr/local/bin', '/opt/homebrew/bin']
    for (const directory of new Set(paths.filter(Boolean))) {
      const candidate = path.join(directory, 'dsh')
      const stat = await fs.stat(candidate).catch(() => undefined)
      if (stat?.isFile() && (stat.mode & 0o111) !== 0) return candidate
    }
  }

  async function launchPersistent(): Promise<RemoteReady> {
    if (windows) return unavailable
    await fs.mkdir(state, { mode: 0o700 }).catch((error: unknown) => {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
    })
    const owner = await fs.lstat(state)
    if (!owner.isDirectory() || owner.uid !== uid || (owner.mode & 0o077) !== 0) return unavailable
    async function query() {
      const response = await readReply({ socketPath, path: '/' }, true)
      if (response?.status === 503) return 'starting' as const
      if (response?.status !== 200) return undefined
      return JSON.parse(response.body.toString()) as RemoteReady
    }
    const previous = await query()
    if (previous !== undefined && previous !== 'starting') return previous
    const startupState = { failed: false }
    if (previous === undefined) {
      const command = await findDsh()
      if (command === undefined) return { error: 'remote-dsh-not-found' }
      // A stale file may belong to a daemon that died while its DSH continued running.
      if (await fs.lstat(socketPath).catch(() => undefined) === undefined) {
        const startup = `const __name=(value)=>value;(${remoteProgram.toString()})(require,'manager','')`
        const manager = cp.spawn(process.execPath, ['-e', startup], { detached: true, stdio: 'ignore', cwd: home })
        manager.once('error', () => { startupState.failed = true })
        manager.unref()
      } else {
        const current = await query()
        if (current === undefined) return unavailable
        if (current !== 'starting') return current
      }
    }
    const deadline = Date.now() + 50_000
    while (!startupState.failed && Date.now() < deadline) {
      const reply = await query()
      if (reply !== undefined && reply !== 'starting') return reply
      await sleep(200)
    }
    return unavailable
  }

  async function manager() {
    const umask = process.umask(0o077)
    const owned: { child?: import('node:child_process').ChildProcess } = {}
    let launch: ActiveEndpoint | undefined
    let startupError: RemoteReady | undefined
    let stopped = false
    let verified = false
    let loginInProgress: Promise<RemoteReady | undefined> | undefined
    const server = http.createServer({ headersTimeout: 3000, requestTimeout: 3000 }, (req, res) => {
      if (req.method === 'POST' && req.url === '/stop') {
        res.writeHead(204).end(stop)
      } else if (req.method !== 'GET' || req.url !== '/') {
        res.writeHead(404).end()
      } else if (startupError !== undefined || launch === undefined) {
        res.writeHead(startupError === undefined ? 503 : 200).end(JSON.stringify(startupError))
      } else {
        void authenticate(launch).then((result) => {
          res.writeHead(result === undefined ? 503 : 200).end(JSON.stringify(result))
        }).catch(() => res.destroy())
      }
    })
    function authenticate(endpoint: ActiveEndpoint) {
      loginInProgress ??= login(endpoint).then((result) => {
        if (result !== undefined) verified = true
        return result
      }).finally(() => { loginInProgress = undefined })
      return loginInProgress
    }
    function stop() {
      if (stopped) return
      stopped = true
      server.close()
      server.closeAllConnections()
      const child = owned.child
      if (child?.pid !== undefined && child.exitCode === null && child.signalCode === null) {
        const group = -child.pid
        sendSignal(group, 'SIGTERM')
        const timeout = setTimeout(() => { sendSignal(group, 'SIGKILL') }, 3000)
        child.once('exit', () => { clearTimeout(timeout) })
      }
    }
    function sendSignal(pid: number, signal: NodeJS.Signals) {
      try {
        process.kill(pid, signal)
      } catch (_alreadyExited) {
        // The managed process group can exit before signal delivery.
      }
    }
    const listening = await new Promise<boolean>((resolve) => {
      server.once('error', () => { resolve(false) })
      server.listen(socketPath, () => { resolve(true) })
    })
    process.umask(umask)
    // The filesystem listener reserves the single launch before spawning a DSH child.
    if (!listening) return
    process.once('SIGTERM', stop)
    process.once('SIGINT', stop)
    const command = await findDsh()
    if (command === undefined) {
      startupError = { error: 'remote-dsh-not-found' }
      setTimeout(stop, 1000)
      return
    }
    const env = { ...process.env, NO_COLOR: '1', PATH: [path.dirname(process.execPath), path.dirname(command), process.env.PATH].join(path.delimiter) }
    const child = cp.spawn(command, ['web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
      detached: true, env, cwd: home, stdio: ['ignore', 'pipe', 'pipe'],
    })
    owned.child = child
    let output = ''
    function capture(chunk: Buffer) {
      if (launch !== undefined) return
      output = (output + chunk.toString()).slice(-32_768)
      const newline = output.lastIndexOf('\n')
      if (newline < 0) return
      launch = launchUrl(output.slice(0, newline + 1))
      if (launch !== undefined) {
        output = ''
        void verifyStartup(launch)
      }
    }
    child.stdout.on('data', capture)
    child.stderr.resume()
    const timeout = setTimeout(() => {
      if (!verified) failed()
    }, 45_000)
    async function verifyStartup(endpoint: ActiveEndpoint) {
      while (!stopped && startupError === undefined) {
        const ready = await authenticate(endpoint).catch(() => undefined)
        if (ready !== undefined) {
          clearTimeout(timeout)
          return
        }
        await sleep(300)
      }
    }
    function failed() {
      if (stopped || startupError !== undefined) return
      clearTimeout(timeout)
      startupError = { error: 'remote-dsh-start-failed' }
      launch = undefined
      setTimeout(stop, 1000)
    }
    child.once('error', failed)
    child.once('exit', failed)
  }

  function relay() {
    const ready = findGo().then(result => result ?? launchPersistent()).catch(() => unavailable)
    const transport = Duplex.from({ readable: process.stdin, writable: process.stdout })
    const server = h2.createServer({ settings: { maxConcurrentStreams: 64 }, maxSessionMemory: 16 })
    server.on('sessionError', () => transport.destroy())
    transport.on('error', () => process.exit(1))
    transport.once('close', () => process.exit(0))
    process.stdin.once('end', () => process.exit(0))
    server.on('stream', (stream, headers) => {
      stream.on('error', () => stream.destroy())
      const method = headers[':method']
      if ((method !== 'GET' || headers[':path'] !== '/ready') && (method !== 'CONNECT' || headers[':authority'] !== 'dsh')) {
        stream.respond({ ':status': 404 }, { endStream: true })
        return
      }
      void ready.then((result) => {
        if (stream.destroyed || stream.closed) return
        if (method === 'GET') {
          stream.respond({ ':status': 200 })
          stream.end(JSON.stringify(result))
          return
        }
        if ('error' in result) {
          stream.respond({ ':status': 503 }, { endStream: true })
          return
        }
        const connection = net.createConnection({ host: '127.0.0.1', port: result.port })
        connection.once('error', () => {
          if (!stream.destroyed && !stream.closed && !stream.headersSent) stream.respond({ ':status': 503 }, { endStream: true })
          else stream.destroy()
        })
        stream.once('close', () => connection.destroy())
        connection.once('connect', () => {
          if (stream.destroyed || stream.closed) return connection.destroy()
          stream.respond({ ':status': 200 })
          stream.pipe(connection).pipe(stream)
        })
      }).catch(() => stream.destroy())
    })
    process.stdout.write(marker, () => server.emit('connection', transport))
  }
  if (role === 'manager') void manager().catch(() => process.exit(1))
  else relay()
}

/** Build the remote program payload for the Node stdin bootstrap.
 * @param marker - Unique marker used to skip remote shell greeting text.
 * @returns UTF-8 JavaScript followed by its NUL framing delimiter.
 */
export function remotePayload(marker: string): string {
  return `const __name=(value)=>value;(${remoteProgram.toString()})(require,'relay',${JSON.stringify(marker)})\0`
}
