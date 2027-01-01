import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readdir, rm, writeFile, readFile, stat, symlink, chmod } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createDeviceStore, deviceKey } from '../src/device-store.ts'
import { deviceAction } from '../src/ssh-device-policy.ts'

const alias = {kind:'alias',alias:'work'}
const manual = {kind:'manual',host:'[::1]',port:2222,user:'tester'}
function row(target,lastConnectedAt=1){return {target,autoConnect:true,lastConnectedAt}}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(),'dsh-store-'))
  t.after(() => rm(root,{recursive:true,force:true}))
  const dir = join(root,'devices')
  return {dir,store:createDeviceStore(dir)}
}

test('preferences survive a fresh store, keep independent targets, and exclude secret fields',async t=>{
  const {dir,store}=await fixture(t)
  assert.deepEqual(await store.load(),[])
  await store.put({...row({...alias,password:'secret'}),cookie:'secret',token:'secret',launchUrl:'secret'})
  const file = join(dir,(await readdir(dir))[0])
  assert.doesNotMatch(await readFile(file,'utf8'),/secret|password|cookie|token|launchUrl/)
  if (process.platform!=='win32') assert.equal((await stat(file)).mode & 0o777,0o600)
  await Promise.all([
    store.put({...row(alias),label:'旧名'}),
    store.put({...row(alias),label:'服务器',autoConnect:false}),
    createDeviceStore(dir).put(row(manual,2)),
  ])
  assert.deepEqual(await createDeviceStore(dir).load(),[row(manual,2),{...row(alias),label:'服务器',autoConnect:false}])
  await store.remove(alias)
  await store.remove(alias)
  assert.deepEqual(await store.load(),[row(manual,2)])
  assert.equal(deviceKey(manual),deviceKey({...manual,host:'::1'}))
  assert.notEqual(deviceKey(alias),deviceKey({kind:'manual',host:'work'}))
  await Promise.all([store.put(row(alias)),store.remove(alias),store.remove(manual)])
  assert.deepEqual(await readdir(dir),[])
})

test('invalid records never become automatic connection targets',async t=>{
  const {dir,store}=await fixture(t)
  await assert.rejects(store.put(row({kind:'manual',host:'host;command'})))
  await assert.rejects(store.put({...row(alias),label:'test\nname'}))
  await store.put(row(alias))
  const path=join(dir,(await readdir(dir))[0])
  await writeFile(path,'{')
  await assert.rejects(store.load())
  await store.put(row(manual))
  let warnings=0
  assert.deepEqual(await store.load(()=>warnings++),[row(manual)])
  assert.equal(warnings,1)
  assert.equal(await readFile(path,'utf8'),'{')
  await writeFile(path,JSON.stringify({...row(manual),version:1}))
  await assert.rejects(store.load())
  await writeFile(path,JSON.stringify({...row(alias),version:1,autoConnect:'false'}))
  await assert.rejects(store.load())
  if(process.platform!=='win32'){
    await writeFile(path,JSON.stringify({...row(alias),version:1}))
    await chmod(path,0o666)
    await assert.rejects(store.load())
    await rm(path)
    await symlink('/dev/null',path)
    await assert.rejects(store.load())
  }
})

test('device management IPC accepts only validated local actions',()=>{
  assert.deepEqual(deviceAction({type:'rename',id:3,label:'  工作站  '}),{type:'rename',id:3,label:'工作站'})
  assert.deepEqual(deviceAction({type:'autoConnect',id:1,enabled:false}),{type:'autoConnect',id:1,enabled:false})
  for (const type of ['forget','reconnect','switch','disconnect']){
    assert.deepEqual(deviceAction({type,id:1,secret:'unused'}),{type,id:1})
    assert.equal(deviceAction({type,id:0}),undefined)
  }
  for(const label of ['x'.repeat(65),'a\u202Eb','a\nb','a\u2028b',false]){
    assert.equal(deviceAction({type:'rename',id:1,label}),undefined)
  }
  assert.equal(deviceAction({type:'autoConnect',id:2,enabled:'false'}),undefined)
})
