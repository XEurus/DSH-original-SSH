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

test('identify the current snapshot, external config and private key without copying account details',()=>{
  const path = 'C:\\Users\\Sensitive User\\Temp\\dsh-openssh-AbC123\\config'
  const prefix = 'Bad permissions. Try removing permissions for user: TEST\\Sensitive (S-1-5-21-999) on file '
  for (const [stderr, reason, code] of [
    [prefix+path+'.\r\nBad owner or permissions on '+path, 'Temporary config permissions', 'config-read-failed'],
    ['Bad owner or permissions on C:/TEMP/dsh-openssh-abc123/2\r\n', 'Temporary config permissions', 'config-read-failed'],
    ['Bad owner or permissions on C:/TEMP/dsh-openssh-other/2', 'SSH config permissions', 'config-read-failed'],
    ['Bad owner or permissions on C:\\Users\\Sensitive\\.ssh\\config', 'SSH config permissions', 'config-read-failed'],
    [prefix+'id_secret.\r\nWARNING: UNPROTECTED PRIVATE KEY FILE!\r\nPermission denied (publickey).', 'Private key permissions', 'authentication-failed'],
    ['Load key "C:/Users/Sensitive/id_secret": bad permissions', 'Private key permissions', 'authentication-failed'],
    ['Bad permissions.', 'Bad permissions', 'ssh-failed'],
  ]) {
    const error = exitError(stderr,255,null,path)
    assert.equal(error.code,code)
    assert.equal(error.diagnostic.detail,'OpenSSH · '+reason+' · exit 255')
    assert.doesNotMatch(JSON.stringify(error),/Sensitive|id_secret|S-1-5|abc123/i)
  }
})

test('a writable snapshot Include fails before authentication and is identified separately', {skip:process.platform==='win32'}, async t=>{
  const {chmod,mkdtemp,rm,writeFile}=await import('node:fs/promises')
  const root=await mkdtemp(join(tmpdir(),'dsh-openssh-'))
  t.after(()=>rm(root,{force:true,recursive:true}))
  const configPath=join(root,'config')
  await writeFile(configPath,'Include "'+join(root,'1')+'"\n',{mode:0o600})
  await writeFile(join(root,'1'),'Host test\n  HostName 127.0.0.1\n',{mode:0o600})
  await chmod(join(root,'1'),0o666)
  await assert.rejects(connectTransport({
    configPath,destination:'127.0.0.1',options:[],
  },AbortSignal.timeout(5000)),e=>{
    assert.equal(e.code,'config-read-failed')
    assert.match(e.diagnostic.detail,/Temporary config permissions · exit 255/)
    return true
  })
})
