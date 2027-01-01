import assert from 'node:assert/strict'
import {test} from 'node:test'
import {exitError, spawnError} from '../src/ssh-backend/diagnostics.ts'
import {deviceError} from '../src/ssh-device-policy.ts'
import {connectTransport} from '../src/ssh-backend/transport.ts'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

test('Windows and POSIX SSH errors carry safe reasons and troubleshooting hints', () => {
  for (const [message, reason, hint] of [
    ['C:\\private\\config line 17: Bad configuration option: private', /line 17/, /配置/],
    ['ssh: connect to host private port 2222: Connection refused', /Connection refused · port 2222/, /拒绝/],
    ['private: Permission denied (publickey,private,password).', /publickey, password/, /认证/],
    ['Could not resolve hostname private', /resolve hostname/, /解析/],
    ['CreateProcessW failed error:2 private', /Proxy process/, /代理/],
    ['ssh_askpass: exec(private): No such file', /ASKPASS/, /验证/],
    ['REMOTE HOST IDENTIFICATION HAS CHANGED! private', /Host key changed/, /主机密钥/],
    ['Load key "private": invalid format', /Invalid key/, /私钥/],
    ['private', /SSH session ended/, /远端引擎/],
  ]) {
    const failure = exitError(message+'\r\nsecret',255)
    const zh = deviceError(failure.code,'zh',failure.diagnostic)
    assert.match(zh,reason)
    assert.match(zh,hint)
    assert.match(zh,/exit 255/)
    assert.doesNotMatch(JSON.stringify(failure), /secret|private/i)
    assert.match(deviceError(failure.code,'en',failure.diagnostic),reason)
  }
  assert.match(spawnError(Object.assign(new Error('private'),{code:'EPERM'})).diagnostic.detail,/EPERM/)
})

test('missing client is diagnosed without leaking its path',async()=>{
  await assert.rejects(connectTransport({
    sshPath:join(tmpdir(),'private-nonexistent-ssh-client.exe'),configPath:'unused',destination:'unused',options:[],
  },AbortSignal.timeout(3000)),e=>e.code==='ssh-not-found' && /ENOENT/.test(e.diagnostic.detail) && !e.diagnostic.detail.includes('private'))
})

test('system SSH reports a malformed configuration before any network access', async t=>{
  const {mkdtemp,rm,writeFile}=await import('node:fs/promises')
  const root=await mkdtemp(join(tmpdir(),'ssh invalid '))
  t.after(()=>rm(root,{force:true,recursive:true}))
  const configPath=join(root,'config')
  await writeFile(configPath,'Host *\n  UnknownPrivateSetting my-secret\n',{mode:0o600})
  await assert.rejects(connectTransport({
    configPath,destination:'127.0.0.1',options:[],
  },AbortSignal.timeout(5000)),e=>{
    assert.equal(e.code,'config-read-failed')
    assert.match(e.diagnostic.detail,/Bad configuration option · line 2 · exit 255/)
    assert.doesNotMatch(JSON.stringify(e), /UnknownPrivateSetting|my-secret|ssh invalid/i)
    return true
  })
})
