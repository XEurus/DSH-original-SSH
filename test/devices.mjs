import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DesktopDevices } from '../src/ssh-devices.ts'
import { deviceAction } from '../src/ssh-device-policy.ts'
import { listConfigDevices, resolveTarget } from '../src/ssh-backend/config.ts'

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
})

const connect = alias => ({type:'connect',target:{kind:'alias',alias}})
function shell(){
  const links = []
  const views = []
  const app = new DesktopDevices({
    list:async()=>[{alias:'first'},{alias:'other'}],
    create(ask) {
      const link = {
        ask, stopped:false,
        subscribe(fn){link.report=fn;return ()=>{link.report=()=>{}}},
        async connect(){return {origin:'http://example.localhost:12345',launchUrl:'private'}},
        async disconnect(){link.stopped=true},
      }
      links.push(link)
      return link
    },
    workspace(endpoint,signal,gone) {
      const gate = Promise.withResolvers()
      const view={gone,signal,shown:false,closed:false,
        ready(){gate.resolve(view)},show(){this.shown=true},close(){this.closed=true}}
      views.push(view)
      return gate.promise
    },
    showPanel(){},closePanel(){},update(){},
  })
  return {app,views,links}
}

test('commit only a ready workspace, retain old on error, and clean up late arrivals',async()=>{
  const {app,views,links}=shell()
  await app.refresh()
  const first=app.dispatch(connect('first'))
  await Promise.resolve()
  assert.equal(app.indicator().phase,'local')
  views[0].ready()
  await first
  assert.equal(app.indicator().label,'first')
  const second=app.dispatch(connect('other'))
  await Promise.resolve()
  links[1].report({phase:'error',code:'host-key-changed'})
  assert.equal(app.indicator().label,'first')
  assert.equal(links[0].stopped,false)
  assert.match(app.panel('zh',false).error,/主机密钥/)
  views[1].ready()
  await second
  assert.equal(views[1].closed,true)
  assert.equal(views[1].shown,false)
  const retry=app.dispatch({type:'retry'})
  await Promise.resolve()
  views[2].ready()
  await retry
  assert.equal(app.indicator().label,'other')
  assert.equal(links[0].stopped,true)
  assert.equal(views[0].closed,true)
  links[2].report({phase:'reconnecting'})
  assert.equal(app.indicator().phase,'reconnecting')
  await app.dispatch({type:'local'})
  assert.equal(links[2].stopped,true)
  assert.deepEqual(app.indicator(),{phase:'local'})
  await app.dispose()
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
})
