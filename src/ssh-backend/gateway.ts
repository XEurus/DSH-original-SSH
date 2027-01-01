/** Browser HTTP and WebSocket gateway for one private Desktop session. */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, request, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http'
import type { Socket } from 'node:net'
import { Duplex } from 'node:stream'
import { DesktopSshError } from './errors.ts'
import type { SshTransport } from './transport.ts'
import type { SshBrowserEndpoint } from './types.ts'

const PARENT_ORIGIN = 'dsh-app://app'
const RESERVED = '/.dsh-ssh-devices/'
const LAUNCH_PATH = RESERVED + 'launch/'
const SCRIPT_PATH = RESERVED + 'remote.js'
const COOKIE_NAME = '__Host-dsh_ssh_session'
const TICKET_LIFETIME_MS = 120_000
const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024
const FRAME_POLICY = `frame-ancestors ${PARENT_ORIGIN}; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'`
const PRIVATE_HEADERS = new Set(['x-dsh-desktop-ssh', 'authorization', 'cookie', 'set-cookie', 'set-cookie2', 'x-dsh-auth-token',
  'authentication-info', 'forwarded', 'x-forwarded-host', 'x-forwarded-for', 'x-forwarded-port', 'x-forwarded-proto', 'referer'])
const HOP_HEADERS = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'transfer-encoding',
  'te', 'trailer', 'upgrade', 'proxy-connection'])
const DOCUMENT_HEADERS = new Set(['content-length', 'content-encoding', 'content-md5', 'content-digest', 'repr-digest',
  'digest', 'etag', 'last-modified', 'accept-ranges', 'content-range'])
const EMBEDDED_DESTINATIONS = new Set(['frame', 'iframe', 'object', 'embed', 'fencedframe', 'document'])
const FALLBACK_SCRIPT = `(() => {
  const notify = () => {
    if (!document.querySelector('aside, [role="complementary"]')) return false;
    window.parent.postMessage({type:'dsh-ssh-ready'},${JSON.stringify(PARENT_ORIGIN)});
    return true;
  };
  if (notify()) return;
  const observer = new MutationObserver(() => { if (notify()) observer.disconnect(); });
  observer.observe(document.documentElement, {childList:true,subtree:true});
})();`

function relayedHeaders(input: IncomingHttpHeaders): IncomingHttpHeaders {
  const nominated = new Set(input.connection?.toLowerCase().split(',').map(field => field.trim()))
  return Object.fromEntries(Object.entries(input).filter(([name]) =>
    !PRIVATE_HEADERS.has(name) && !HOP_HEADERS.has(name) && !nominated.has(name) && !name.startsWith('access-control-')))
}

function browserHeaders(): IncomingHttpHeaders {
  return {
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'content-security-policy': FRAME_POLICY,
    'x-content-type-options': 'nosniff',
  }
}

function responseHeaders(input: IncomingHttpHeaders, upstreamOrigin: string): IncomingHttpHeaders {
  const headers = relayedHeaders(input)
  const policies = String(headers['content-security-policy'] ?? '').split(',').map(policy =>
    policy.split(';').filter(directive => !/^\s*frame-ancestors(?:\s|$)/iu.test(directive)).join(';').trim()).filter(Boolean)
  for (const name of ['alt-svc', 'clear-site-data', 'x-frame-options', 'refresh', 'content-location', 'link']) delete headers[name]
  Object.assign(headers, browserHeaders())
  headers['content-security-policy'] = [...policies, FRAME_POLICY].join(', ')
  if (headers.location !== undefined) {
    const redirect = URL.parse(headers.location, upstreamOrigin)
    if (redirect === null || redirect.origin !== upstreamOrigin || redirect.searchParams.has('token')
      || redirect.username || redirect.password || redirect.pathname.startsWith('//')) delete headers.location
    else headers.location = redirect.pathname + redirect.search + redirect.hash
  }
  return headers
}

function validPath(path: string | undefined): path is string {
  return path !== undefined && path.startsWith('/') && !path.startsWith('//') && !/[\\#]/u.test(path)
}

function iframeNavigation(request: IncomingMessage): boolean {
  return request.headers['sec-fetch-mode'] === 'navigate' && request.headers['sec-fetch-dest'] === 'iframe'
}

function matchesSecret(value: string, expected: Buffer): boolean {
  const supplied = Buffer.from(value)
  return supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

function allowedReferrer(value: string | undefined, origin: string): boolean {
  if (value === undefined) return true
  const parsed = URL.parse(value)
  return parsed !== null && (parsed.origin === origin || (parsed.protocol === 'dsh-app:' && parsed.host === 'app'
    && parsed.username === '' && parsed.password === ''))
}

async function readBrowserScript(): Promise<string> {
  return readFile(new URL('./remote.js', import.meta.url), 'utf8').catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return FALLBACK_SCRIPT
    throw error
  })
}

async function injectBrowserScript(reply: IncomingMessage, response: ServerResponse, headers: IncomingHttpHeaders): Promise<void> {
  if (reply.headers['content-encoding'] !== undefined && reply.headers['content-encoding'] !== 'identity') {
    sendHttpFailure(response, 502)
    reply.destroy()
    return
  }
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of reply) {
    const buffer = Buffer.from(chunk)
    bytes += buffer.length
    if (bytes > MAX_DOCUMENT_BYTES) {
      sendHttpFailure(response, 502)
      reply.destroy()
      return
    }
    chunks.push(buffer)
  }
  if (response.destroyed) return
  for (const name of DOCUMENT_HEADERS) delete headers[name]
  const script = `<script src="${SCRIPT_PATH}" defer></script>`
  const document = Buffer.concat(chunks).toString()
  const html = /<\/head\s*>/iu.test(document) ? document.replace(/<\/head\s*>/iu, `${script}</head>`) : document + script
  response.writeHead(200, headers).end(html)
}

function sendHttpFailure(response: ServerResponse, code: number) {
  if (response.destroyed) return
  if (response.headersSent) response.destroy()
  else response.writeHead(code, browserHeaders()).end()
}

function sendUpgradeFailure(socket: Duplex, code: 403 | 503) {
  if (socket.destroyed) return
  const reason = code === 403 ? 'Forbidden' : 'Service Unavailable'
  socket.end(`HTTP/1.1 ${code} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
}

/** Bind a private loopback gateway for one browser iframe session.
 * @returns Browser coordinates, transport attachment controls and gateway disposal.
 */
export async function openGateway(): Promise<{
  endpoint: SshBrowserEndpoint
  attach(transport: SshTransport | undefined): void
  close(): Promise<void>
}> {
  const sockets = new Set<Socket>()
  let transport: SshTransport | undefined
  let origin = ''
  let authority = ''
  const hostname = `dsh-${randomBytes(16).toString('hex')}.localhost`
  const ticket = randomBytes(32).toString('base64url')
  const ticketBytes = Buffer.from(ticket)
  const secret = randomBytes(32).toString('base64url')
  const secretBytes = Buffer.from(secret)
  const script = await readBrowserScript()
  let ticketDeadline: number | undefined
  let redeemed = false

  function correctHost(incoming: IncomingMessage): boolean {
    return incoming.headers.host === authority && incoming.headersDistinct.host?.length === 1
  }

  function authorized(incoming: IncomingMessage, upgrade: boolean): boolean {
    const { cookie, origin: requestOrigin, 'sec-fetch-site': site, 'sec-fetch-dest': destination } = incoming.headers
    if (!redeemed || !correctHost(incoming) || cookie === undefined) return false
    const values = cookie.split(';').map(value => value.trim()).filter(value => value.startsWith(COOKIE_NAME + '='))
    if (values.length !== 1 || !matchesSecret(values[0]?.slice(COOKIE_NAME.length + 1) ?? '', secretBytes)) return false
    if (upgrade) return requestOrigin === origin && (site === undefined || site === 'same-origin')
    if (site !== 'same-origin' || incoming.headers['service-worker'] !== undefined || destination === 'serviceworker') return false
    if (incoming.headers['sec-fetch-mode'] === 'navigate' || (typeof destination === 'string' && EMBEDDED_DESTINATIONS.has(destination))) {
      if (!iframeNavigation(incoming)) return false
    }
    if (requestOrigin !== undefined) return requestOrigin === origin
    return incoming.method === 'GET' || incoming.method === 'HEAD'
  }

  function redeem(incoming: IncomingMessage, response: ServerResponse, path: string) {
    const requestOrigin = incoming.headers.origin
    if (redeemed || ticketDeadline === undefined || Date.now() > ticketDeadline || !correctHost(incoming)
      || incoming.method !== 'GET' || !iframeNavigation(incoming) || !matchesSecret(path.slice(LAUNCH_PATH.length), ticketBytes)
      || (requestOrigin !== undefined && requestOrigin !== PARENT_ORIGIN) || !allowedReferrer(incoming.headers.referer, origin)) {
      sendHttpFailure(response, 403)
      return
    }
    if (transport === undefined) {
      sendHttpFailure(response, 503)
      return
    }
    redeemed = true
    // A 303 keeps the parent's cross-site navigation chain. Start a fresh
    // navigation from this local document so DSH receives a same-origin GET.
    response.writeHead(200, {
      ...browserHeaders(),
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': `${FRAME_POLICY}; default-src 'none'`,
      'set-cookie': `${COOKIE_NAME}=${secret}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned`,
    }).end('<!doctype html><meta http-equiv="refresh" content="0;url=/">')
  }

  async function forward(incoming: IncomingMessage, response: ServerResponse) {
    const path = incoming.url
    if (!validPath(path)) {
      sendHttpFailure(response, 403)
      return
    }
    if (path.startsWith(LAUNCH_PATH)) {
      redeem(incoming, response, path)
      return
    }
    if (!authorized(incoming, false)) {
      sendHttpFailure(response, 403)
      return
    }
    if (path.startsWith(RESERVED)) {
      if (path !== SCRIPT_PATH || incoming.method !== 'GET') sendHttpFailure(response, 404)
      else response.writeHead(200, { ...browserHeaders(), 'content-type': 'text/javascript; charset=utf-8' }).end(script)
      return
    }
    const active = transport
    if (active === undefined) {
      sendHttpFailure(response, 503)
      return
    }
    const abort = new AbortController()
    response.once('close', () => { abort.abort() })
    incoming.once('error', () => { abort.abort() })
    try {
      const channel = await active.open(abort.signal)
      if (abort.signal.aborted || active !== transport) {
        channel.destroy()
        sendHttpFailure(response, 503)
        return
      }
      const headers = relayedHeaders(incoming.headers)
      const document = incoming.method === 'GET' && /^\/(?:index\.html)?(?:\?|$)/u.test(path)
      if (document) {
        headers['accept-encoding'] = 'identity'
        for (const name of ['range', 'if-range', 'if-match', 'if-none-match', 'if-modified-since', 'if-unmodified-since']) delete headers[name]
      }
      headers.host = active.authority
      headers.cookie = active.cookie
      if (headers.origin !== undefined) headers.origin = 'http://' + active.authority
      // Normalize HTTP/1 header strings to bytes before the HTTP/2 tunnel.
      // Node 24.16 can corrupt a header batched with a binary request body.
      const upstream = request({
        path, method: incoming.method, headers, signal: abort.signal,
        createConnection: () => Duplex.from({ readable: channel, writable: channel }),
      }, (reply) => {
        const failedReply = () => { if (!response.writableEnded) sendHttpFailure(response, 502) }
        reply.once('error', failedReply)
        reply.once('aborted', failedReply)
        const status = reply.statusCode ?? 502
        const outgoing = responseHeaders(reply.headers, 'http://' + active.authority)
        if (status >= 300 && status < 400 && reply.headers.location !== undefined && outgoing.location === undefined) {
          sendHttpFailure(response, 403)
          reply.destroy()
        } else if (document && status === 200 && /^text\/html(?:;|$)/iu.test(reply.headers['content-type'] ?? '')) {
          void injectBrowserScript(reply, response, outgoing).catch(() => { sendHttpFailure(response, 502) })
        } else {
          response.writeHead(status, outgoing)
          reply.pipe(response)
        }
      })
      upstream.once('error', () => { sendHttpFailure(response, 502) })
      incoming.pipe(upstream)
    } catch (_forwardFailed) {
      sendHttpFailure(response, 502)
    }
  }

  async function upgrade(incoming: IncomingMessage, downstream: Duplex, head: Buffer) {
    const path = incoming.url
    if (!validPath(path) || path.startsWith(RESERVED) || incoming.method !== 'GET'
      || incoming.headers.upgrade?.toLowerCase() !== 'websocket' || !authorized(incoming, true)) {
      sendUpgradeFailure(downstream, 403)
      return
    }
    const active = transport
    if (active === undefined) {
      sendUpgradeFailure(downstream, 503)
      return
    }
    const abort = new AbortController()
    downstream.once('close', () => { abort.abort() })
    downstream.pause()
    try {
      const channel = await active.open(abort.signal)
      if (abort.signal.aborted || active !== transport) {
        channel.destroy()
        sendUpgradeFailure(downstream, 503)
        return
      }
      const headers = relayedHeaders(incoming.headers)
      headers.host = active.authority
      headers.origin = 'http://' + active.authority
      headers.cookie = active.cookie
      headers.connection = 'Upgrade'
      headers.upgrade = 'websocket'
      const upstream = request({ path, headers, createConnection: () => channel })
      upstream.once('error', () => { sendUpgradeFailure(downstream, 503) })
      upstream.once('response', (response) => {
        response.destroy()
        sendUpgradeFailure(downstream, 503)
      })
      downstream.once('close', () => upstream.destroy())
      upstream.once('upgrade', (response, upgraded, pending) => {
        upgraded.once('error', () => downstream.destroy())
        upgraded.once('close', () => downstream.destroy())
        downstream.once('close', () => upgraded.destroy())
        if (response.statusCode !== 101 || response.headers.upgrade?.toLowerCase() !== 'websocket') {
          upgraded.destroy()
          sendUpgradeFailure(downstream, 503)
          return
        }
        const accepted: IncomingHttpHeaders = { connection: 'Upgrade', upgrade: 'websocket' }
        for (const name of ['sec-websocket-accept', 'sec-websocket-extensions', 'sec-websocket-protocol']) {
          const value = response.headers[name]
          if (value !== undefined) accepted[name] = value
        }
        const listed = Object.entries(accepted).flatMap(([name, value]) => [value].flat().map(item => `${name}: ${item}`))
        downstream.write(['HTTP/1.1 101 Switching Protocols', ...listed, '', ''].join('\r\n'))
        if (pending.length > 0) downstream.write(pending)
        if (head.length > 0) upgraded.write(head)
        downstream.pipe(upgraded).pipe(downstream)
      })
      upstream.end()
    } catch (_upgradeFailed) {
      sendUpgradeFailure(downstream, 503)
    }
  }

  const server = createServer({ maxHeaderSize: 16384, headersTimeout: 10000, requestTimeout: 30000 }, (req, res) => {
    void forward(req, res)
  })
  server.maxConnections = 128
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    void upgrade(req, socket, head)
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (address === null || typeof address === 'string') {
    server.close()
    throw new DesktopSshError('ssh-failed')
  }
  authority = `${hostname}:${address.port}`
  origin = 'http://' + authority
  return {
    endpoint: { origin, launchUrl: origin + LAUNCH_PATH + ticket },
    attach(active) {
      if (active === undefined) for (const socket of sockets) socket.destroy()
      if (active !== undefined) ticketDeadline ??= Date.now() + TICKET_LIFETIME_MS
      transport = active
    },
    close() {
      transport = undefined
      for (const socket of sockets) socket.destroy()
      return new Promise<void>(resolve => server.close(() => { resolve() }))
    },
  }
}
