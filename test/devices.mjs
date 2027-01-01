import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deviceKey } from '../src/device-store.ts'
import { DesktopDevices } from '../src/ssh-devices.ts'
import { deviceAction } from '../src/ssh-device-policy.ts'
import { listConfigDevices, resolveTarget } from '../src/ssh-backend/config.ts'
import { exitError } from '../src/ssh-backend/diagnostics.ts'
import { DesktopSshError } from '../src/ssh-backend/errors.ts'

test('reads concrete SSH aliases and Include without executing a connection', async t => {
  const root = await mkdtemp(join(tmpdir(), 'devices-test-'))
  t.after(() => rm(root,{force:true,recursive:true}))
  await writeFile(join(root,'config'),'Include "'+join(root,'cloud.conf')+'"\nHost laptop\nHost *\n',{mode:0o600})
  await writeFile(join(root,'cloud.conf'),'Host server cloud !invalid *.local\n  HostName 127.0.0.1\n',{mode:0o600})
  const devices = await listConfigDevices(join(root,'config'))
  assert.deepEqual(devices.map(d=>d.alias), ['server','cloud','laptop'])
  assert.throws(()=>resolveTarget({kind:'alias',alias:'unlisted'},devices))
  assert.equal(resolveTarget({kind:'manual',host:'[::1]',port:2222},devices).destination,'::1')
})

test('rejects invalid actions, options as hosts, and malformed ports', () => {
  for (const value of [null,{}, {type:'open'}, {type:'answer',id:1.2,value:true},
    {type:'connect',target:{kind:'manual',host:'-oOption'}},
    {type:'connect',target:{kind:'alias',alias:'host\nother'}},
    {type:'connect',target:{kind:'manual',host:'host',port:65536}},
  ]) assert.equal(deviceAction(value),undefined)
  assert.deepEqual(deviceAction({type:'refresh',options:'ignored'}),{type:'refresh'})
  for (const type of ['switch', 'disconnect']) {
    for (const id of [undefined, '1', 0, -1, 1.2, Infinity, Number.MAX_SAFE_INTEGER+1]) {
      assert.equal(deviceAction({type,id}),undefined)
    }
    assert.deepEqual(deviceAction({type,id:2,options:'ignored'}),{type,id:2})
  }
})

const connect = alias => ({type:'connect',target:{kind:'alias',alias}})
const manual = (host, fields = {}) => ({type:'connect',target:{kind:'manual',host,...fields}})
const status = app => app.panel('en',false)
const savedAlias = (alias, options = {}) => ({target:connect(alias).target,autoConnect:true,lastConnectedAt:1,...options})
const tick = () => new Promise(resolve => setImmediate(resolve))

function memoryStore(initial = []) {
  const records = new Map(initial.map(record => [deviceKey(record.target), record]))
  const mutations = []
  return {
    records, mutations,
    async load() { return initial },
    async put(record) { mutations.push(record); records.set(deviceKey(record.target), record) },
    async remove(target) { mutations.push(target); records.delete(deviceKey(target)) },
  }
}

function shell(store, options = {}) {
  const links = []
  const views = []
  const events = []
  const app = new DesktopDevices({
    list:async()=>[{alias:'first'},{alias:'other'}],
    create(ask) {
      const link = {
        ask, stopped:false,
        subscribe(fn){link.report=fn;fn({phase:'disconnected'});return ()=>{link.report=()=>{}}},
        async connect(target,signal){
          link.target=target
          link.signal=signal
          if (options.connect) await options.connect(link)
          return {origin:'http://example.localhost:12345',launchUrl:'private'}
        },
        async disconnect(){link.stopped=true; await options.disconnect?.(link)},
      }
      links.push(link)
      return link
    },
    workspace(endpoint,signal,gone) {
      const gate = Promise.withResolvers()
      const view={gone,signal,shows:0,closed:false,
        ready(){gate.resolve(view)},show(){this.shows++},close(){this.closed=true}}
      views.push(view)
      return gate.promise
    },
    showPanel(){events.push('open')},closePanel(){events.push('close')},local(){events.push('local')},update(){events.push('update')},
  }, store)
  async function load(action) {
    const selected = app.dispatch(action)
    await tick()
    views.at(-1).ready()
    await selected
  }
  return {app,views,links,events,load}
}

test('save only a ready workspace, retain old on error, and clean up late arrivals',async()=>{
  const store=memoryStore()
  const {app,views,links}=shell(store)
  await app.refresh()
  const first=app.dispatch(connect('first'))
  await Promise.resolve()
  assert.equal(app.indicator().phase,'local')
  assert.deepEqual(status(app).saved,[])
  assert.equal(store.records.size,0)
  views[0].ready()
  await first
  assert.equal(app.indicator().label,'first')
  assert.equal(store.records.get('alias:first').autoConnect,true)
  assert.ok(store.records.get('alias:first').lastConnectedAt>0)
  const second=app.dispatch(connect('other'))
  await Promise.resolve()
  links[1].report({phase:'error',code:'host-key-changed'})
  assert.equal(app.indicator().label,'first')
  assert.equal(links[0].stopped,false)
  assert.match(app.panel('zh',false).error,/主机密钥/)
  views[1].ready()
  await second
  assert.equal(views[1].closed,true)
  assert.equal(views[1].shows,0)
  assert.equal(store.records.size,1)
  const retry=app.dispatch({type:'retry'})
  await tick()
  views[2].ready()
  await retry
  assert.equal(app.indicator().label,'other')
  assert.equal(links[0].stopped,false)
  assert.equal(views[0].closed,false)
  await app.dispose()
})

test('switches ready devices and saves an offline device when it disconnects',async()=>{
  const store=memoryStore()
  const {app,views,links,events,load}=shell(store)
  await app.refresh()
  await load(connect('first'))
  await load(connect('other'))
  const [first,other]=status(app).saved
  assert.deepEqual(first,{id:first.id,label:'first',address:'first',alias:'first',active:false,autoConnect:true,phase:'connected'})
  assert.deepEqual(other,{id:other.id,label:'other',address:'other',alias:'other',active:true,autoConnect:true,phase:'connected'})
  assert.notEqual(first.id,other.id)
  assert.deepEqual(status(app).devices,[{alias:'first'},{alias:'other'}])

  await app.dispatch({type:'local'})
  assert.deepEqual(events.slice(-3),['local','close','update'])
  assert.deepEqual(app.indicator(),{phase:'local'})
  assert.deepEqual(status(app).saved.map(device=>device.active),[false,false])
  assert.ok(links.every(link=>!link.stopped))
  assert.ok(views.every(view=>!view.closed))

  await app.dispatch(connect('first'))
  assert.equal(app.indicator().label,'first')
  assert.equal(views[0].shows,2)
  await app.dispatch({type:'switch',id:other.id})
  assert.equal(app.indicator().label,'other')
  assert.equal(views[1].shows,2)
  assert.equal(links.length,2)

  const before = events.length
  await app.dispatch({type:'disconnect',id:first.id})
  assert.deepEqual(events.slice(before),['update'])
  assert.deepEqual(status(app).saved,[{...first,autoConnect:false,phase:'offline'},other])
  assert.equal(store.records.get('alias:first').autoConnect,false)
  assert.equal(views[0].closed,true)
  assert.equal(links[0].stopped,true)
  assert.equal(views[1].closed,false)
  assert.equal(links[1].stopped,false)
  await app.dispatch({type:'disconnect',id:other.id})
  assert.deepEqual(app.indicator(),{phase:'local'})
  assert.deepEqual(status(app).saved.map(device=>device.phase),['offline','offline'])
  assert.deepEqual(events.slice(-2),['local','update'])
  assert.equal(links[1].stopped,true)
  assert.equal(views[1].closed,true)

  await load({type:'switch',id:first.id})
  assert.deepEqual(status(app).saved[0],{...first,active:true,autoConnect:false})
  assert.equal(store.records.get('alias:first').autoConnect,false)
  assert.equal(links.length,3)
  await app.dispose()
})

test('reuses the same manual SSH arguments and keeps aliases and different accounts or ports separate',async()=>{
  const {app,views,links,load}=shell()
  await app.refresh()
  await load(connect('first'))
  await load(manual('first'))
  await load(manual('first',{user:'admin'}))
  await load(manual('first',{port:2222}))
  await load(manual('[::1]',{user:'admin'}))
  const sessions=status(app).saved
  assert.deepEqual(sessions.map(({label,alias})=>[label,alias]),[
    ['first','first'],['first',undefined],['admin@first',undefined],['first:2222',undefined],['admin@[::1]',undefined],
  ])
  await app.dispatch(manual('first',{port:22}))
  await app.dispatch(manual('::1',{port:22,user:'admin'}))
  assert.equal(status(app).saved.find(device=>device.active).id,sessions[4].id)
  assert.deepEqual(views.map(view=>view.shows),[1,2,1,1,2])
  assert.equal(links.length,5)
  await app.dispose()
  assert.ok(links.every(link=>link.stopped))
  assert.ok(views.every(view=>view.closed))
})

test('a background connection cannot present verification or override a foreground prompt',async()=>{
  const {app,views,links,events,load}=shell()
  await app.refresh()
  await load(connect('first'))
  await load(connect('other'))
  links[0].report({phase:'reconnecting'})
  assert.equal(status(app).saved[0].phase,'reconnecting')
  assert.deepEqual(app.indicator(),{phase:'connected',label:'other'})
  links[0].report({phase:'connected'})
  assert.equal(status(app).saved[0].phase,'connected')

  const challenge={kind:'host-key',host:'first',keyType:'ed25519',fingerprint:'SHA256:fingerprint'}
  const before=events.length
  assert.equal(await links[0].ask(challenge,new AbortController().signal),undefined)
  assert.equal(events.length,before)
  assert.equal(status(app).prompt,undefined)

  links[1].report({phase:'reconnecting'})
  const foreground=links[1].ask({kind:'password',host:'other',message:'Password:'},new AbortController().signal)
  const prompt=status(app).prompt
  const prompted=events.length
  links[0].report({phase:'error',code:'host-key-rejected'})
  views[0].gone()
  assert.deepEqual(events.slice(prompted),['update'])
  assert.deepEqual(status(app).prompt,prompt)
  assert.equal(status(app).error,undefined)
  assert.equal(status(app).canRetry,false)
  assert.deepEqual(app.indicator(),{phase:'reconnecting',label:'other'})
  assert.deepEqual(status(app).saved.map(device=>device.phase),['auth-required','reconnecting'])
  assert.equal(links[0].stopped,true)
  assert.equal(views[0].closed,true)

  await app.dispatch({type:'local'})
  assert.equal(await foreground,undefined)
  assert.equal(links[1].stopped,false)
  assert.equal(status(app).prompt,undefined)
  await app.dispose()
})

test('switching to a ready workspace cancels a pending switch and ignores its late readiness',async()=>{
  const {app,views,links,load}=shell()
  await app.refresh()
  await load(connect('first'))
  await app.dispatch({type:'local'})
  const [first]=status(app).saved
  const pending=app.dispatch(connect('other'))
  await Promise.resolve()
  await app.dispatch({type:'switch',id:first.id})
  assert.equal(app.indicator().label,'first')
  assert.equal(views[0].shows,2)
  assert.equal(links[0].stopped,false)
  assert.equal(links[1].stopped,true)
  assert.equal(views[1].signal.aborted,true)
  views[1].ready()
  views[1].gone()
  await pending
  assert.equal(views[1].closed,true)
  assert.equal(views[1].shows,0)
  assert.equal(status(app).error,undefined)
  assert.deepEqual(status(app).saved,[{...first,active:true}])
  await app.dispose()
})

test('disposing the window releases loaded and pending sessions',async()=>{
  const {app,views,links,events,load}=shell()
  await app.refresh()
  await load(connect('first'))
  await load(connect('other'))
  const pending=app.dispatch(manual('third'))
  await Promise.resolve()
  await app.dispose()
  assert.ok(links.every(link=>link.stopped))
  assert.ok(views.every(view=>view.signal.aborted))
  assert.deepEqual(status(app).saved,[])
  const afterDispose=events.length
  views[2].ready()
  views[2].gone()
  await pending
  assert.ok(views.every(view=>view.closed))
  assert.equal(views[2].shows,0)
  assert.equal(events.length,afterDispose)
})

test('prompts are single-use and disappear on cancellation',async()=>{
  const {app,links,views}=shell()
  await app.refresh()
  const pending=app.dispatch(connect('other'))
  await Promise.resolve()
  const ask=()=>links[0].ask({kind:'password',message:'Password:',host:'other'},new AbortController().signal)
  const challenge=ask()
  const id=app.panel('zh',false).prompt.id
  await app.dispatch({type:'answer',id,value:true})
  assert.equal(app.panel('zh',false).prompt.id,id)
  await app.dispatch({type:'answer',id,value:'answer'})
  assert.equal(await challenge,'answer')
  assert.equal(app.panel('zh',false).prompt,undefined)
  const next=ask()
  await app.dispatch({type:'answer',id,value:'old answer'})
  await app.dispatch({type:'cancel'})
  assert.equal(await next,undefined)
  assert.equal(views[0].signal.aborted,true)
  views[0].ready()
  await pending
  await app.dispose()
})

test('a failed connection retains details after a configuration refresh until retry',async()=>{
  const {app,views,links}=shell()
  await app.refresh()
  const first=app.dispatch(connect('first'))
  await Promise.resolve()
  links[0].report({phase:'error',code:'config-read-failed',diagnostic:{zh:'配置错误',en:'Invalid configuration',detail:'OpenSSH · line 12 · exit 255'}})
  views[0].ready()
  await first
  await app.refresh()
  assert.match(app.panel('zh',false).error,/配置错误\nOpenSSH · line 12 · exit 255/)
  assert.match(app.panel('en',false).error,/Invalid configuration/)
  assert.equal(app.panel('zh',false).retryLabel,'first')
  await app.dispose()
})

test('restores enabled records quietly with at most two starts and stable IDs',async()=>{
  const store=memoryStore([
    savedAlias('first',{label:'Work laptop'}),savedAlias('other'),savedAlias('queued'),
    savedAlias('disabled',{autoConnect:false}),
  ])
  let reads=0
  const read=store.load
  store.load=()=>{reads++;return read()}
  const {app,links,views,events}=shell(store)
  const started=app.start()
  assert.equal(app.start(),started)
  await started
  assert.equal(reads,1)
  assert.deepEqual(links.map(link=>link.target.alias),['first','other'])
  const [first,other,queued,disabled]=status(app).saved
  assert.deepEqual(first,{id:first.id,label:'Work laptop',address:'first',alias:'first',active:false,autoConnect:true,phase:'connecting'})
  assert.equal(other.phase,'connecting')
  assert.equal(queued.phase,'offline')
  assert.equal(disabled.autoConnect,false)

  views[0].ready()
  await tick()
  assert.deepEqual(links.map(link=>link.target.alias),['first','other','queued'])
  views[1].ready()
  views[2].ready()
  await tick()
  assert.deepEqual(status(app).saved.map(device=>device.id),[first.id,other.id,queued.id,disabled.id])
  assert.deepEqual(status(app).saved.map(device=>device.phase),['connected','connected','connected','offline'])
  assert.deepEqual(app.indicator(),{phase:'local'})
  assert.ok(views.every(view=>view.shows===0))
  assert.ok(events.every(event=>event==='update'))
  await app.dispatch({type:'switch',id:other.id})
  assert.deepEqual(app.indicator(),{phase:'connected',label:'other'})
  assert.equal(links.length,3)
  await app.dispose()
})

test('silently declines background verification and lets a manual switch authenticate',async()=>{
  const store=memoryStore([savedAlias('first'),savedAlias('other')])
  const password={kind:'password',host:'first',message:'Password:'}
  const hostKey={kind:'host-key',host:'other',keyType:'ed25519',fingerprint:'SHA256:fingerprint'}
  const {app,links,views,events}=shell(store,{async connect(link) {
    const attempt=links.indexOf(link)
    const answer=await link.ask(link.target.alias==='first'?password:hostKey,link.signal)
    if (attempt<2) {
      assert.equal(answer,undefined)
      throw new DesktopSshError('ssh-failed')
    }
    assert.equal(answer,'secret')
  }})
  await app.start()
  await tick()
  const [first,other]=status(app).saved
  assert.equal(first.phase,'auth-required')
  assert.match(first.error,/authentication failed/)
  assert.equal(other.phase,'auth-required')
  assert.match(other.error,/host key was not accepted/)
  assert.equal(status(app).error,undefined)
  assert.equal(status(app).prompt,undefined)
  assert.equal(status(app).canRetry,false)
  assert.ok(events.every(event=>event==='update'))
  assert.equal(store.mutations.length,0)

  const switched=app.dispatch({type:'switch',id:first.id})
  const prompt=status(app).prompt
  assert.equal(prompt.kind,'password')
  assert.equal(app.indicator().phase,'local')
  await app.dispatch({type:'answer',id:prompt.id,value:'secret'})
  await tick()
  views[0].ready()
  await switched
  assert.equal(status(app).saved[0].id,first.id)
  assert.equal(status(app).saved[0].active,true)
  assert.equal(status(app).saved[0].error,undefined)
  assert.equal(store.mutations.length,1)
  assert.equal(JSON.stringify(store.mutations).includes('secret'),false)
  await app.dispose()
})

test('promotes an in-flight restoration into a foreground switch without opening another connection',async()=>{
  const store=memoryStore([savedAlias('first'),savedAlias('other'),savedAlias('queued')])
  const {app,views,links}=shell(store)
  await app.start()
  const [first,other]=status(app).saved
  const switched=app.dispatch({type:'switch',id:other.id})
  await app.dispatch({type:'autoConnect',id:other.id,enabled:false})
  assert.equal(links[1].stopped,false)
  assert.equal(links.length,2)
  assert.equal(status(app).label,'other')
  assert.equal(status(app).phase,'connecting')
  assert.equal(app.indicator().phase,'local')
  views[0].ready()
  await tick()
  assert.equal(links.length,3)
  assert.equal(status(app).saved.find(device=>device.id===first.id).phase,'connected')
  assert.equal(views[0].shows,0)
  views[1].ready()
  await switched
  assert.equal(links.length,3)
  assert.equal(views[1].shows,1)
  assert.equal(status(app).saved[1].autoConnect,false)
  assert.equal(store.records.get('alias:other').autoConnect,false)
  assert.deepEqual(app.indicator(),{phase:'connected',label:'other'})
  await app.dispose()
  assert.equal(links[2].signal.aborted,true)
  views[2].ready()
  await tick()
  assert.equal(views[2].closed,true)
})

test('backs off after retryable network failures and cancels the delay on disabling auto-connect',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const store=memoryStore([savedAlias('first')])
  const {app,views,links,events}=shell(store)
  await app.start()
  const [{id}]=status(app).saved
  const lost=exitError('ssh: connect to host first port 22: Network is unreachable',255)
  const fail=link=>link.report({phase:'error',code:lost.code,diagnostic:lost.diagnostic})
  fail(links[0])
  assert.equal(status(app).saved[0].phase,'offline')
  assert.match(status(app).saved[0].error,/Network unreachable/)
  t.mock.timers.tick(4999)
  assert.equal(links.length,1)
  t.mock.timers.tick(1)
  await tick()
  assert.equal(links.length,2)
  fail(links[1])
  t.mock.timers.tick(9999)
  assert.equal(links.length,2)
  t.mock.timers.tick(1)
  await tick()
  assert.equal(links.length,3)
  fail(links[2])
  await app.dispatch({type:'autoConnect',id,enabled:false})
  t.mock.timers.tick(120_000)
  assert.equal(links.length,3)

  await app.dispatch({type:'autoConnect',id,enabled:true})
  await tick()
  assert.equal(links.length,4)
  views[3].ready()
  await tick()
  links[3].report({phase:'reconnecting'})
  assert.equal(status(app).saved[0].phase,'reconnecting')
  assert.equal(links.length,4)
  fail(links[3])
  t.mock.timers.tick(5000)
  await tick()
  assert.equal(links.length,5)
  assert.ok(events.every(event=>event==='update'))
  assert.deepEqual(app.indicator(),{phase:'local'})
  fail(links[4])
  await app.dispose()
  t.mock.timers.tick(120_000)
  assert.equal(links.length,5)
})

test('leaves authentication, changed host keys and invalid configurations for manual recovery',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {app,links,events}=shell(memoryStore([
    savedAlias('first'),savedAlias('other'),savedAlias('missing'),savedAlias('negotiation'),
  ]))
  await app.start()
  links[0].report({phase:'error',code:'authentication-failed'})
  links[1].report({phase:'error',code:'host-key-changed'})
  await tick()
  links[2].report({phase:'error',code:'invalid-target'})
  const error=exitError('Unable to negotiate with first port 22',255)
  links[3].report({phase:'error',code:error.code,diagnostic:error.diagnostic})
  t.mock.timers.tick(600_000)
  await tick()
  assert.equal(links.length,4)
  assert.deepEqual(status(app).saved.map(device=>device.phase),['auth-required','offline','offline','offline'])
  assert.ok(status(app).saved.every(device=>device.error))
  assert.ok(events.every(event=>event==='update'))
  await app.dispose()
})

test('toggles off a pending restoration and keeps a ready session when automatic connection is disabled',async()=>{
  const store=memoryStore([savedAlias('first',{autoConnect:false})])
  const {app,links,views,load}=shell(store)
  await app.start()
  const [{id}]=status(app).saved
  assert.equal(links.length,0)
  await app.dispatch({type:'autoConnect',id,enabled:true})
  await tick()
  assert.equal(status(app).saved[0].phase,'connecting')
  await app.dispatch({type:'autoConnect',id,enabled:false})
  assert.equal(status(app).saved[0].phase,'offline')
  assert.equal(links[0].signal.aborted,true)
  views[0].ready()
  await tick()
  assert.equal(views[0].closed,true)
  assert.equal(views[0].shows,0)

  await load({type:'switch',id})
  await app.dispatch({type:'autoConnect',id,enabled:true})
  await app.dispatch({type:'autoConnect',id,enabled:false})
  assert.equal(links.length,2)
  assert.equal(links[1].stopped,false)
  assert.equal(status(app).saved[0].active,true)
  assert.equal(store.records.get('alias:first').autoConnect,false)
  await app.dispose()
})

test('renames a saved row, rebuilds its session on reconnect and forgets its record',async()=>{
  const store=memoryStore()
  const teardown=Promise.withResolvers()
  const {app,links,views,load}=shell(store,{disconnect:link=>link===links[0]?teardown.promise:undefined})
  await load(manual('[::1]',{port:2222,user:'admin'}))
  const [first]=status(app).saved
  await app.dispatch({type:'rename',id:first.id,label:'  Lab host  '})
  assert.deepEqual(app.indicator(),{phase:'connected',label:'Lab host'})
  assert.deepEqual(status(app).saved[0],{...first,label:'Lab host'})
  assert.equal([...store.records.values()][0].label,'Lab host')

  const rebuilt=app.dispatch({type:'reconnect',id:first.id})
  assert.equal(links[0].stopped,true)
  assert.equal(views[0].closed,true)
  assert.equal(status(app).saved[0].phase,'connecting')
  assert.equal(links.length,1)
  teardown.resolve()
  await tick()
  views[1].ready()
  await rebuilt
  assert.equal(links.length,2)
  assert.deepEqual(status(app).saved[0],{...first,label:'Lab host'})
  await app.dispatch({type:'rename',id:first.id,label:'  '})
  assert.deepEqual(status(app).saved[0],first)
  assert.equal([...store.records.values()][0].label,undefined)

  await app.dispatch({type:'forget',id:first.id})
  assert.deepEqual(app.indicator(),{phase:'local'})
  assert.equal(links[1].stopped,true)
  assert.equal(store.records.size,0)
  assert.deepEqual(status(app).saved,[])
  await app.dispatch({type:'switch',id:first.id})
  assert.equal(links.length,2)
  await app.dispose()
})

test('merges preferences loaded during the first foreground connect without duplicating the target',async()=>{
  const reading=Promise.withResolvers()
  const store=memoryStore()
  store.load=()=>reading.promise
  const {app,links,views}=shell(store)
  const started=app.start()
  const selected=app.dispatch(manual('::1',{port:22}))
  assert.equal(links.length,1)
  reading.resolve([
    {target:manual('[::1]').target,label:'Existing',autoConnect:false,lastConnectedAt:1},
    {target:manual('::1',{port:22}).target,autoConnect:true,lastConnectedAt:1},
  ])
  await started
  await tick()
  assert.equal(links.length,1)
  views[0].ready()
  await selected
  assert.equal(status(app).saved.length,1)
  assert.equal(status(app).saved[0].label,'Existing')
  assert.equal(status(app).saved[0].autoConnect,false)
  assert.equal(store.mutations.length,1)
  await app.dispose()
})

test('a late store load respects a manual cancellation and still restores other devices',async()=>{
  const reading=Promise.withResolvers()
  const record={target:manual('server').target,autoConnect:true,lastConnectedAt:1}
  const {app,links}=shell({...memoryStore(),load:()=>reading.promise})
  const started=app.start()
  const selected=app.dispatch(manual('server'))
  await app.dispatch({type:'cancel'})
  assert.equal(links[0].signal.aborted,true)
  reading.resolve([record,savedAlias('other')])
  await Promise.all([started,selected])
  assert.deepEqual(links.map(link=>link.target),[record.target,connect('other').target])
  assert.equal(status(app).saved[0].phase,'offline')
  assert.equal(status(app).saved[0].autoConnect,true)
  assert.deepEqual(app.indicator(),{phase:'local'})
  await app.dispose()
})

test('serializes preference writes and reports sanitized storage failures',async()=>{
  const store=memoryStore()
  store.load=async()=>{throw Error('private path')}
  const put=store.put
  store.put=async()=>{throw Error('private path')}
  const {app,load}=shell(store)
  await app.start()
  assert.match(status(app).storageError,/Could not load saved SSH devices/)
  assert.doesNotMatch(status(app).storageError,/private path/)
  await load(manual('server'))
  assert.match(status(app).storageError,/Could not save SSH device changes/)
  const [{id}]=status(app).saved
  const previous=Promise.withResolvers()
  store.put=async record=>{await previous.promise;await put(record)}
  const renamed=app.dispatch({type:'rename',id,label:'Retired'})
  const forgotten=app.dispatch({type:'forget',id})
  assert.deepEqual(status(app).saved,[])
  assert.equal(store.mutations.length,0)
  previous.resolve()
  await Promise.all([renamed,forgotten])
  assert.deepEqual(store.mutations.map(record=>record.label),['Retired',undefined])
  assert.equal(store.records.size,0)
  assert.equal(status(app).storageError,'Could not load saved SSH devices.')
  await app.dispose()
})

test('ignores a late store load after window disposal',async()=>{
  const reading=Promise.withResolvers()
  const {app,links,events}=shell({...memoryStore(),load:()=>reading.promise})
  const started=app.start()
  await app.dispose()
  const afterDispose=events.length
  reading.resolve([savedAlias('first')])
  await started
  assert.equal(links.length,0)
  assert.deepEqual(status(app).saved,[])
  assert.equal(events.length,afterDispose)
})
