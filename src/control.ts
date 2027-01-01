import type {DeviceAction, DeviceIndicator, DevicePanel} from './ssh-device-api.ts'

interface ControlEvents {
  update(indicator:DeviceIndicator, panel:DevicePanel):void
  showPanel():void
  closePanel():void
  workspace(data:{id:number,origin:string,launchUrl:string}):void
  show(id:number):void
  local():void
  remove(id:number):void
  offline():void
}

/** Only the top-level Desktop owner gets the control channel. Never forward it to a workspace. */
export function createControl(events:ControlEvents) {
  const config = (window as Window & {__DSH_SSH_DEVICES__?:{key:string,port:number}}).__DSH_SSH_DEVICES__
  if (window.top !== window || location.origin !== 'dsh-app://app' || !config ||
      !Number.isInteger(config.port) || config.port < 1 || config.port > 65535 ||
      !/^[a-zA-Z0-9_-]{43}$/u.test(config.key)) return
  const socket = new WebSocket('ws://127.0.0.1:' + config.port + '/devices')
  const html = document.documentElement
  const theme = () => ({
    dark: getComputedStyle(html).colorScheme === 'dark',
    language: /^zh/i.test(html.lang || navigator.language) ? 'zh' : 'en',
  })
  let disposed = false
  let openRequested = false
  function send(value:object) {
    if (!disposed && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value))
  }
  const observer = new MutationObserver(() => send({type:'theme',...theme()}))
  const dispose = () => {
    disposed = true
    observer.disconnect()
    window.removeEventListener('pagehide',dispose)
    socket.close()
  }
  window.addEventListener('pagehide',dispose,{once:true})
  socket.onopen = () => {
    send({type:'hello',key:config.key,...theme()})
    observer.observe(html,{attributes:true,attributeFilter:['lang','style','data-ds-theme-source']})
    if (openRequested) send({type:'open'})
  }
  socket.onclose = () => {
    if (disposed) return
    dispose()
    events.offline()
  }
  socket.onmessage = event => {
    if (disposed) return
    const data = JSON.parse(event.data)
    switch (data.type) {
      case 'open': events.showPanel(); break
      case 'close': events.closePanel(); break
      case 'update': events.update(data.indicator,data.panel); break
      case 'workspace': events.workspace(data); break
      case 'show': events.show(data.id); break
      case 'local': events.local(); break
      case 'remove': events.remove(data.id); break
    }
  }
  return {
    open() {
      if (socket.readyState === WebSocket.CONNECTING) openRequested = true
      else send({type:'open'})
    },
    send: (action:DeviceAction) => send({type:'action',action}),
    ready: (id:number) => send({type:'ready',id}),
    failed: (id:number) => send({type:'failed',id}),
    dispose,
  }
}
