import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { connect as connectH2, createServer as createH2Server } from 'node:http2'
import { connect } from 'node:net'
import { test } from 'node:test'
import { openGateway } from '../src/ssh-backend/gateway.ts'

const iframe = {
  'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe',
  referer: 'dsh-app://app/',
}
const sameOriginIframe = {
  'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe',
}
const subresource = { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }
const remoteCookie = 'dsh-auth-example=internal-cookie'
const scriptPath = '/.dsh-ssh-devices/remote.js'

async function environment(context) {
  const received = []
  const sockets = new Set()
  const upstream = createServer((req, res) => {
    received.push({ headers: req.headers, path: req.url, method: req.method })
    if (req.url === '/' || req.url === '/index.html') {
      const body = '<!doctype html><html><head><title>Remote DSH</title></head><body><aside>Test sidebar</aside></body></html>'
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(body), etag: '"upstream"',
        'set-cookie': `${remoteCookie}; HttpOnly`, 'x-frame-options': 'DENY',
        'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
        'access-control-allow-origin': '*', 'clear-site-data': '"cookies"',
      }).end(body)
    } else if (req.url === '/redirect-local') {
      res.writeHead(302, { location: `http://${req.headers.host}/other?filter=active` }).end()
    } else if (req.url === '/redirect-token') {
      res.writeHead(302, { location: '/?token=remote-launch-secret' }).end()
    } else if (req.url === '/redirect-external') {
      res.writeHead(302, { location: 'https://other.example/' }).end()
    } else {
      req.pipe(res)
    }
  })
  upstream.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  upstream.on('upgrade', (req, socket) => {
    received.push({ headers: req.headers, path: req.url, method: req.method })
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    const response = 'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n'
      + `Sec-WebSocket-Accept: ${accept}\r\nSet-Cookie: ${remoteCookie}\r\nX-Fake-Auth: private\r\n\r\n`
    socket.write(Buffer.concat([Buffer.from(response), Buffer.from([0x81, 0x02, 0x6f, 0x6b])]))
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const { port } = upstream.address()
  const gateway = await openGateway()
  const transport = {
    authority: `127.0.0.1:${port}`,
    cookie: remoteCookie,
    open: async () => {
      const socket = connect(port, '127.0.0.1')
      await once(socket, 'connect')
      return socket
    },
  }
  gateway.attach(transport)
  context.after(async () => {
    await gateway.close()
    for (const socket of sockets) socket.destroy()
    await new Promise(resolve => upstream.close(resolve))
  })
  return { gateway, received, transport }
}

function call(url, headers = {}, body, method = body === undefined ? 'GET' : 'POST') {
  const target = new URL(url)
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: target.port, path: target.pathname + target.search,
      method, headers: { host: target.host, ...headers }, signal: AbortSignal.timeout(4_000) }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('error', reject)
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString() }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

function websocket(origin, headers) {
  const target = new URL(origin)
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: target.port, path: '/ws', signal: AbortSignal.timeout(4_000),
      headers: { host: target.host, connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': 13,
        'sec-websocket-key': randomBytes(16).toString('base64'), ...headers },
    })
    req.on('error', reject)
    req.on('response', (res) => { res.resume(); resolve({ status: res.statusCode }) })
    req.on('upgrade', (res, socket, head) => {
      socket.on('error', reject)
      if (head.length > 0) resolve({ status: res.statusCode, headers: res.headers, head, socket })
      else socket.once('data', chunk => resolve({ status: res.statusCode, headers: res.headers, head: chunk, socket }))
    })
    req.end()
  })
}

async function exchange(launchUrl) {
  const redeemed = await call(launchUrl, iframe)
  assert.equal(redeemed.status, 200)
  assert.equal(redeemed.headers['content-type'], 'text/html; charset=utf-8')
  assert.equal(redeemed.body, '<!doctype html><meta http-equiv="refresh" content="0;url=/">')
  assert.equal(redeemed.headers.location, undefined)
  assert.equal(redeemed.headers['x-content-type-options'], 'nosniff')
  const policy = redeemed.headers['content-security-policy'].split(';').map(value => value.trim())
  for (const directive of ["default-src 'none'", 'frame-ancestors dsh-app://app', "frame-src 'none'",
    "object-src 'none'", "base-uri 'self'", "form-action 'self'"]) {
    assert.ok(policy.includes(directive), directive)
  }
  assert.equal(redeemed.headers['cache-control'], 'no-store')
  assert.equal(redeemed.headers['referrer-policy'], 'no-referrer')
  const [cookie] = redeemed.headers['set-cookie']
  assert.match(cookie, /^__Host-dsh_ssh_session=[a-zA-Z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=None; Partitioned$/u)
  assert.doesNotMatch(cookie, /Domain=/iu)
  return cookie.split(';', 1)[0]
}

test('exchanges a one-use iframe ticket on one host and keeps its cookie outside the upstream', async (context) => {
  const { gateway, received, transport } = await environment(context)
  const { origin, launchUrl } = gateway.endpoint
  assert.match(origin, /^http:\/\/dsh-[0-9a-f]{32}\.localhost:[0-9]+$/u)
  assert.equal(new URL(launchUrl).origin, origin)
  assert.equal((await call(origin + '/', iframe)).status, 403)
  assert.equal((await call(launchUrl, { ...iframe, 'sec-fetch-dest': 'document' })).status, 403)
  assert.equal((await call(launchUrl, { ...iframe, origin: 'https://other.example' })).status, 403)
  assert.equal((await call(launchUrl, { ...iframe, referer: 'https://other.example/' })).status, 403)
  assert.equal((await call(launchUrl, { ...iframe, host: 'localhost' })).status, 403)
  const cookie = await exchange(launchUrl)
  assert.equal((await call(launchUrl, { ...iframe, cookie })).status, 403)
  assert.equal((await call(origin + '/', { ...iframe, cookie })).status, 403)
  assert.equal((await call(origin + '/', { ...sameOriginIframe, 'sec-fetch-site': 'cross-site', cookie })).status, 403)
  assert.equal(received.length, 0)

  const document = await call(origin + '/', { ...sameOriginIframe, cookie, 'accept-encoding': 'gzip' })
  assert.equal(document.status, 200)
  assert.match(document.body, /<script src="\/\.dsh-ssh-devices\/remote\.js" defer><\/script><\/head>/u)
  assert.equal(document.headers['set-cookie'], undefined)
  assert.equal(document.headers['x-frame-options'], undefined)
  assert.equal(document.headers['access-control-allow-origin'], undefined)
  assert.equal(document.headers['clear-site-data'], undefined)
  assert.equal(document.headers.etag, undefined)
  assert.match(document.headers['content-security-policy'], /default-src 'self'/u)
  assert.match(document.headers['content-security-policy'], /frame-ancestors dsh-app:\/\/app; frame-src 'none'/u)
  assert.doesNotMatch(document.headers['content-security-policy'], /frame-ancestors 'none'/u)
  assert.equal(received.at(-1).headers.cookie, remoteCookie)
  assert.equal(received.at(-1).headers.host, transport.authority)
  assert.equal(received.at(-1).headers['accept-encoding'], 'identity')
  assert.equal(received.at(-1).headers.referer, undefined)

  const script = await call(origin + scriptPath, { ...subresource, cookie, 'sec-fetch-dest': 'script' })
  assert.equal(script.status, 200)
  assert.match(script.headers['content-type'], /javascript/u)
  assert.match(script.body, /dsh-ssh-ready/u)
  assert.doesNotMatch(script.body, /internal-cookie/u)
  assert.equal(received.length, 1)
  assert.equal((await call(origin + scriptPath, subresource)).status, 403)

  const other = await openGateway()
  context.after(() => other.close())
  other.attach(transport)
  assert.notEqual(other.endpoint.origin, origin)
  assert.notEqual(await exchange(other.endpoint.launchUrl), cookie)
  assert.equal((await call(other.endpoint.origin + '/', { ...sameOriginIframe, cookie })).status, 403)
})

test('blocks foreign fetches and navigations, workers and credential-bearing redirects', async (context) => {
  const { gateway, received, transport } = await environment(context)
  const { origin, launchUrl } = gateway.endpoint
  const cookie = await exchange(launchUrl)
  assert.equal((await call(origin + '/api', { ...subresource, cookie, origin: 'https://other.example' })).status, 403)
  assert.equal((await call(origin + '/api', { ...subresource, 'sec-fetch-site': 'same-site', cookie })).status, 403)
  assert.equal((await call(origin + '/api', { ...subresource, cookie: `${cookie}; ${cookie}` })).status, 403)
  assert.equal((await call(origin + '/', { ...iframe, cookie, 'sec-fetch-dest': 'document' })).status, 403)
  assert.equal((await call(origin + '/', { ...sameOriginIframe, cookie, 'sec-fetch-dest': 'document' })).status, 403)
  assert.equal((await call(origin + '/embedding', { ...iframe, cookie })).status, 403)
  assert.equal((await call(origin + '/sw.js', { ...subresource, cookie, 'service-worker': 'script' })).status, 403)
  assert.equal((await call(origin + '/sw.js', { ...subresource, cookie, 'sec-fetch-dest': 'serviceworker' })).status, 403)
  assert.equal(received.length, 0)

  const posted = await call(origin + '/api', { ...subresource, cookie, origin,
    authorization: 'Bearer renderer-secret', 'x-dsh-auth-token': 'renderer-token' }, 'payload')
  assert.equal(posted.status, 200)
  assert.equal(posted.body, 'payload')
  assert.equal(received.at(-1).headers.origin, `http://${transport.authority}`)
  assert.equal(received.at(-1).headers.cookie, remoteCookie)
  assert.equal(received.at(-1).headers.authorization, undefined)
  assert.equal(received.at(-1).headers['x-dsh-auth-token'], undefined)
  const local = await call(origin + '/redirect-local', { ...subresource, cookie })
  assert.equal(local.status, 302)
  assert.equal(local.headers.location, '/other?filter=active')
  for (const path of ['/redirect-external', '/redirect-token']) {
    const result = await call(origin + path, { ...subresource, cookie })
    assert.equal(result.status, 403)
    assert.equal(result.headers.location, undefined)
    assert.equal(result.body, '')
  }
})

test('preserves POST headers and body through an HTTP/2 CONNECT stream', async (context) => {
  const { gateway, received, transport } = await environment(context)
  const relay = createH2Server()
  relay.on('stream', async stream => {
    const socket = await transport.open()
    stream.on('error', () => socket.destroy())
    stream.on('close', () => socket.destroy())
    socket.on('error', () => stream.destroy())
    stream.respond({ ':status': 200 })
    stream.pipe(socket).pipe(stream)
  })
  relay.listen(0, '127.0.0.1')
  await once(relay, 'listening')
  const client = connectH2('http://127.0.0.1:' + relay.address().port)
  context.after(() => { client.destroy(); relay.close() })
  gateway.attach({
    ...transport,
    async open() {
      const stream = client.request({ ':method': 'CONNECT', ':authority': 'dsh' })
      await once(stream, 'response')
      return stream
    },
  })
  const { origin, launchUrl } = gateway.endpoint
  const cookie = await exchange(launchUrl)
  const payload = JSON.stringify({ method: 'list', payload: { label: '工作区' } })
  const response = await call(origin + '/api/session/list', {
    ...subresource, origin, cookie, 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload),
  }, payload)
  assert.equal(response.status, 200)
  assert.equal(response.body, payload)
  assert.equal(received[0].method, 'POST')
  assert.equal(received[0].path, '/api/session/list')
  assert.equal(received[0].headers['content-type'], 'application/json')
})

test('admits WebSockets by session and exact Origin, and preserves the browser session on reconnect', async (context) => {
  const { gateway, received, transport } = await environment(context)
  const { origin, launchUrl } = gateway.endpoint
  const cookie = await exchange(launchUrl)
  assert.equal((await websocket(origin, { origin })).status, 403)
  assert.equal((await websocket(origin, { cookie })).status, 403)
  assert.equal((await websocket(origin, { origin: 'https://other.example', cookie })).status, 403)
  assert.equal(received.length, 0)
  const ws = await websocket(origin, { origin, cookie, 'sec-fetch-site': 'same-origin' })
  assert.equal(ws.status, 101)
  assert.deepEqual(ws.head, Buffer.from([0x81, 0x02, 0x6f, 0x6b]))
  assert.equal(ws.headers['set-cookie'], undefined)
  assert.equal(ws.headers['x-fake-auth'], undefined)
  assert.equal(received.at(-1).headers.origin, `http://${transport.authority}`)
  assert.equal(received.at(-1).headers.cookie, remoteCookie)
  const closed = once(ws.socket, 'close')
  gateway.attach(undefined)
  await closed
  assert.equal((await call(origin + '/', { ...sameOriginIframe, cookie })).status, 503)
  gateway.attach(transport)
  assert.equal((await call(origin + '/', { ...sameOriginIframe, cookie })).status, 200)
  assert.equal((await call(launchUrl, iframe)).status, 403)
})
