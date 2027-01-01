/** The local DSH host owns all SSH state. Each application window has its own lifetime. */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { WebSocketServer, WebSocket } from 'ws'
import { DesktopSshBackend, DesktopSshError } from './ssh-backend/index.ts'
import { createDeviceStore, type DeviceStore } from './device-store.ts'
import { DesktopDevices } from './ssh-devices.ts'
import { deviceAction } from './ssh-device-policy.ts'

export const name = 'dsh-ssh-devices'
export const inject = ['webServer']
type Peer = { principal: {kind:string}, signal:AbortSignal }
interface HostContext {
  on(name: 'webserver/index-inject', cb:(rows:unknown[], peer:Peer)=>void): void
  effect(cb:()=>()=>Promise<void>, label:string): void
}

function session(socket: WebSocket, capability: Buffer, store: DeviceStore) {
  let authenticated = false
  let language: 'zh' | 'en' = 'zh'
  let dark = false
  let next = 0
  const views = new Map<number, {ready():void, failed():void}>()
  const timer = setTimeout(() => socket.terminate(), 5000)
  const send = (type:string, data:object = {}) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({type,...data}))
  }
  const update = () => send('update', {indicator: devices.indicator(), panel: devices.panel(language, dark)})
  const devices: DesktopDevices = new DesktopDevices({
    list: () => new DesktopSshBackend().listDevices(),
    create: prompt => new DesktopSshBackend({
      prompt, askpassPath:process.execPath,
      askpassArgs:[fileURLToPath(new URL('./askpass.cjs', import.meta.url))],
    }),
    update,
    showPanel: () => send('open'),
    closePanel: () => send('close'),
    local: () => send('local'),
    workspace(endpoint, signal, gone) {
      return new Promise((resolve,reject) => {
        const id = ++next
        let loaded = false
        const remove = () => {
          clearTimeout(limit)
          signal.removeEventListener('abort', cancel)
          if (views.delete(id)) send('remove',{id})
        }
        const cancel = () => { remove(); reject(new Error('Workspace unavailable')) }
        const limit = setTimeout(() => {
          remove()
          reject(new DesktopSshError('remote-dsh-unavailable', {
            zh: 'SSH 已连接，等待工作区加载超时。请检查本机代理是否拦截 *.localhost',
            en: 'SSH connected, but the workspace timed out. Check proxy exclusions for *.localhost.',
            detail: 'Workspace timeout · 45 s',
          }))
        }, 45_000)
        if (signal.aborted) { cancel(); return }
        signal.addEventListener('abort', cancel, {once:true})
        views.set(id, {
          ready() {
            if (loaded) return
            loaded = true
            clearTimeout(limit)
            resolve({show: () => send('show',{id}), close: remove})
          },
          failed() { if (loaded) gone(); else cancel() },
        })
        send('workspace', {id,origin:endpoint.origin,launchUrl:endpoint.launchUrl})
      })
    },
  }, store)
  socket.on('error', () => socket.terminate())
  socket.on('message', (raw, binary) => {
    if (binary) return socket.terminate()
    let msg
    try { msg = JSON.parse(raw.toString()) } catch { return socket.terminate() }
    if (!msg || typeof msg !== 'object') return socket.terminate()
    if (!authenticated) {
      if (msg.type !== 'hello' || typeof msg.key !== 'string' || Buffer.byteLength(msg.key) !== capability.length
        || !timingSafeEqual(Buffer.from(msg.key),capability)) return socket.terminate()
      authenticated = true
      clearTimeout(timer)
    } else if (msg.type === 'hello') return socket.terminate()
    switch (msg.type) {
      case 'hello': case 'theme':
        language = msg.language === 'en' ? 'en' : 'zh'
        dark = msg.dark === true
        update()
        if (msg.type === 'hello') void devices.start().catch(() => socket.terminate())
        break
      case 'open':
        send('open')
        update()
        void devices.refresh()
        break
      case 'ready': views.get(msg.id)?.ready(); break
      case 'failed': views.get(msg.id)?.failed(); break
      case 'action': {
        const action = deviceAction(msg.action)
        if (action) void devices.dispatch(action).catch(() => socket.terminate())
        break
      }
    }
  })
  return new Promise<void>(resolve => socket.once('close', () => {
    clearTimeout(timer)
    void devices.dispose().then(resolve,resolve)
  }))
}

export async function apply(ctx:HostContext) {
  // The Web and CLI profiles cannot provide the trusted Desktop parent frame.
  if (!process.connected || !/[\\/]dsh-desktop-host[\\/]lib[\\/]index\.js$/u.test(process.argv[1] ?? '')) return
  const store = createDeviceStore()
  const key = randomBytes(32).toString('base64url')
  const capability = Buffer.from(key)
  const server = createServer((_,res) => res.writeHead(403).end())
  const ws = new WebSocketServer({ noServer:true, maxPayload:32_768, perMessageDeflate:false })
  const live = new Set<Promise<void>>()
  let owner: Peer | undefined
  let stopped = false
  await new Promise<void>((resolve,reject) => {
    server.once('error',reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('No loopback address')
  const host = '127.0.0.1:' + addr.port
  server.on('upgrade',(req,socket,head) => {
    if (stopped || !owner || owner.signal.aborted || req.url !== '/devices' || req.headers.host !== host ||
        req.headers.origin !== 'dsh-app://app' || req.headersDistinct.origin?.length !== 1 ||
        req.headersDistinct.host?.length !== 1 || live.size >= 16) return socket.destroy()
    ws.handleUpgrade(req,socket,head,client => {
      const done = session(client,capability,store)
      live.add(done)
      void done.then(() => live.delete(done))
    })
  })
  // Desktop collects this table for its own authenticated peer at host startup.
  ctx.on('webserver/index-inject',(rows,peer) => {
    if (peer?.principal.kind !== 'owner' || stopped || peer.signal.aborted) return
    if (!owner) {
      owner = peer
      peer.signal.addEventListener('abort', disconnect, {once:true})
    }
    if (owner === peer) rows.push({kind:'global',name:'__DSH_SSH_DEVICES__',value:{port:addr.port,key}})
  })
  function disconnect() { for (const client of ws.clients) client.terminate() }
  ctx.effect(() => async () => {
    stopped = true
    owner?.signal.removeEventListener('abort', disconnect)
    disconnect()
    ws.close()
    const closed = new Promise<void>(resolve => server.close(() => resolve()))
    server.closeAllConnections()
    await Promise.all([closed,...live])
  },'SSH devices: local control channel')
}
