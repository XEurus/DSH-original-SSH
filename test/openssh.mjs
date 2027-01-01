// Run an actual OpenSSH client against a loopback-only fixture. No shell or commands execute on the server.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { resolveSshPath } from '../src/ssh-backend/windows.ts'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { build } from 'esbuild'
import ssh2 from 'ssh2'
import { connectTransport } from '../src/ssh-backend/transport.ts'
import { prepareConnectionConfig } from '../src/ssh-backend/config.ts'

test('system OpenSSH with spaced paths, fingerprint confirmation, password, key permissions and remote command', {timeout: 60000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'DSH test '))
  t.after(() => rm(root, {recursive:true, force:true}))
  const askpass = join(root, 'askpass.cjs')
  await build({entryPoints:['src/ssh-backend/askpass-cli.ts'], outfile:askpass, bundle:true, platform:'node',format:'cjs'})
  const password = randomBytes(24).toString('hex')
  const key = generateKeyPairSync('rsa', {modulusLength:2048}).privateKey.export({type:'pkcs1',format:'pem'})
  const identity = join(root,'disposable test key')
  const keygen = process.platform === 'win32' ? join(dirname(resolveSshPath()),'ssh-keygen.exe') : 'ssh-keygen'
  execFileSync(keygen,['-q','-t','ed25519','-f',identity,'-N','','-C','fixture'],{windowsHide:true,timeout:5000})
  const publicKey = ssh2.utils.parseKey(await readFile(identity+'.pub'))
  assert.equal(publicKey.type,'ssh-ed25519')
  let execReceived = false
  const server = new ssh2.Server({hostKeys:[key]}, client => {
    client.on('error',()=>{})
    client.on('authentication', auth => {
      if (auth.method==='password' && auth.username==='tester' && auth.password===password) auth.accept()
      else if (auth.method==='publickey' && auth.username==='tester' &&
        auth.key.data.equals(publicKey.getPublicSSH()) &&
        (!auth.signature || publicKey.verify(auth.blob,auth.signature,auth.hashAlgo)===true)) auth.accept()
      else auth.reject(['password','publickey'])
    })
    client.on('ready',()=>client.on('session',accept=>accept().on('exec',(accept, reject, info)=>{
      if (!info.command.startsWith('node -e ')) return reject()
      execReceived = true
      const stream=accept()
      stream.on('error',()=>{})
      stream.once('data',()=>{stream.exit(42);stream.end()})
    })))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const file = join(root,'config')
  const known = join(root,'known_hosts').replaceAll('\\','/')
  await writeFile(file, [
    'Host key-fixture','  PreferredAuthentications publickey','  IdentitiesOnly yes',
    '  IdentityFile "'+identity.replaceAll('\\','/')+'"',
    'Host local-fixture','  PreferredAuthentications password','  PubkeyAuthentication no',
    'Host *','  HostName 127.0.0.1','  User tester','  Port '+server.address().port,
    '  UserKnownHostsFile "'+known+'"','  GlobalKnownHostsFile none',
    '  IdentityAgent none','',
  ].join('\r\n'), {mode:0o600})
  const config = await prepareConnectionConfig(file).catch(error => {
    if (process.env.CI) console.log('::error::Snapshot setup '+error.diagnostic?.detail)
    throw error
  })
  t.after(config.close)
  const prompts=[]
  try {
    await connectTransport({configPath:config.path,destination:'local-fixture',options:[],
      askpassPath:process.env.DSH_TEST_ELECTRON ?? process.execPath,askpassArgs:[askpass],
      prompt:async challenge=>{
        prompts.push(challenge.kind)
        if (challenge.kind==='host-key') return true
        if (challenge.kind==='password') return password
      }},AbortSignal.timeout(25000))
    assert.fail('fixture does not implement a workspace')
  } catch (e) {
    console.log('OpenSSH fixture', prompts, execReceived, e.code, e.diagnostic?.detail)
    if (process.env.CI && !execReceived) console.log("::error::OpenSSH fixture " + JSON.stringify({prompts, code:e.code, detail:e.diagnostic?.detail}))
    assert.equal(e.code,'ssh-failed')
    assert.deepEqual(prompts,['host-key','password'])
    assert.equal(execReceived,true)
    assert.match(e.diagnostic.detail,/Remote command exited · exit 42/)
  }
  const loginWithKey = () => connectTransport({configPath:config.path,destination:'key-fixture',options:[]},AbortSignal.timeout(8000))
  execReceived = false
  await assert.rejects(loginWithKey(),e => {
    if (process.env.CI && !execReceived) console.log('::error::Key authentication fixture '+e.diagnostic?.detail)
    assert.equal(e.diagnostic?.detail,'OpenSSH · Remote command exited · exit 42')
    return true
  })
  assert.equal(execReceived,true)

  // Deliberately expose only the throwaway fixture key to exercise OpenSSH's refusal.
  if (process.platform==='win32') {
    const icacls = join(process.env.SystemRoot,'System32','icacls.exe')
    execFileSync(icacls,[identity,'/grant','*S-1-1-0:R'],{windowsHide:true,timeout:5000})
  } else {
    await chmod(identity,0o644)
  }
  execReceived = false
  await assert.rejects(loginWithKey(),e => {
    if (process.env.CI && !e.diagnostic?.detail.includes('Private key permissions')) console.log('::error::Key permission fixture '+e.diagnostic?.detail)
    assert.equal(e.code,'authentication-failed')
    assert.match(e.diagnostic.detail,/Private key permissions/)
    return true
  })
  assert.equal(execReceived,false)
  if (process.env.DSH_TEST_ELECTRON && process.versions.electron) await writeFile('desktop-fixture.ok','ok')
})
