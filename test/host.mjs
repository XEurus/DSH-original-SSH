import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { WebSocket } from 'ws'
import { createDeviceStore } from '../src/device-store.ts'
import '../build.mjs'
const {apply}=await import('../lib/index.js')

// Simulate Desktop's forked host in this isolated Node test process.
test('the Desktop owner alone receives control, and its lifetime bounds all connections', {timeout:5000}, async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-host-test-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(async () => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { force: true, recursive: true })
  })
  await createDeviceStore().put({target:{kind:'alias',alias:'fixture'},label:'Offline device',autoConnect:false,lastConnectedAt:1})
  const initial = process.argv[1]
  const connected = Object.getOwnPropertyDescriptor(process,'connected')
  let collect, dispose
  try {
    Object.defineProperty(process,'connected',{value:true,configurable:true})
    process.argv[1]='/test/node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js'
    await apply({
      on(name,cb) { assert.equal(name,'webserver/index-inject'); collect=cb },
      effect(start) { dispose=start() },
    })
  } finally {
    process.argv[1]=initial
    if (connected) Object.defineProperty(process,'connected',connected)
    else delete process.connected
  }
  t.after(dispose)
  const abort=new AbortController()
  const owner={principal:{kind:'owner'},signal:abort.signal}
  const rows=[]
  collect(rows,{...owner,principal:{kind:'guest'}})
  assert.equal(rows.length,0)
  collect(rows,owner)
  collect(rows,{...owner})
  assert.equal(rows.length,1)
  const {port,key}=rows[0].value
  const url='ws://127.0.0.1:'+port+'/devices'
  const from=origin=>new WebSocket(url,{origin})
  const untrusted=from('http://remote.localhost')
  await once(untrusted,'error')
  const invalid=from('dsh-app://app')
  await once(invalid,'open')
  invalid.send(JSON.stringify({type:'hello',key:'x'.repeat(key.length)}))
  await once(invalid,'close')
  const authorized=from('dsh-app://app')
  await once(authorized,'open')
  const loaded=Promise.withResolvers()
  function collectSaved(data) {
    const row=JSON.parse(data.toString()).panel?.saved?.[0]
    if(row) { authorized.off('message',collectSaved); loaded.resolve(row) }
  }
  authorized.on('message',collectSaved)
  authorized.send(JSON.stringify({type:'hello',key,language:'en',dark:true}))
  const [raw]=await once(authorized,'message')
  const state=JSON.parse(raw.toString())
  assert.equal(state.indicator.phase,'local')
  assert.deepEqual(state.panel.devices,[])
  assert.deepEqual(state.panel.saved,[])
  assert.equal(state.panel.language,'en')
  assert.equal(raw.toString().includes(key),false)

  const saved=await loaded.promise
  assert.equal(saved.label,'Offline device')
  assert.equal(saved.phase,'offline')
  assert.equal(saved.autoConnect,false)
  assert.equal(saved.active,false)
  const messages=[]
  const local=Promise.withResolvers()
  function collectLocal(data) {
    const message=JSON.parse(data.toString())
    messages.push(message)
    if (message.type==='update') {
      authorized.off('message',collectLocal)
      local.resolve()
    }
  }
  authorized.on('message',collectLocal)
  for (const action of [{type:'switch',id:saved.id+1},{type:'disconnect',id:-1},{type:'local'}]) {
    authorized.send(JSON.stringify({type:'action',action}))
  }
  await local.promise
  assert.deepEqual(messages.map(message=>message.type),['local','close','update'])
  assert.deepEqual(messages[0],{type:'local'})
  assert.deepEqual(messages[2].indicator,{phase:'local'})

  const closed=once(authorized,'close')
  abort.abort()
  await closed
})
