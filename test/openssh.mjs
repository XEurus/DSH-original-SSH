// Run an actual OpenSSH client against a loopback-only fixture. No shell or commands execute on the server.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { join } from 'node:path'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { build } from 'esbuild'
import ssh2 from 'ssh2'
import { connectTransport } from '../src/ssh-backend/transport.ts'
import { prepareConnectionConfig } from '../src/ssh-backend/config.ts'

test('system OpenSSH with spaced paths, fingerprint confirmation, password and remote command', {timeout: 35000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'DSH test '))
  t.after(() => rm(root, {recursive:true, force:true}))
  const askpass = join(root, 'askpass.cjs')
  await build({entryPoints:['src/ssh-backend/askpass-cli.ts'], outfile:askpass, bundle:true, platform:'node',format:'cjs'})
  const password = randomBytes(24).toString('hex')
  const key = generateKeyPairSync('rsa', {modulusLength:2048}).privateKey.export({type:'pkcs1',format:'pem'})
  let execReceived = false
  const server = new ssh2.Server({hostKeys:[key]}, client => {
    client.on('error',()=>{})
    client.on('authentication', auth => {
      if (auth.method==='password' && auth.username==='tester' && auth.password===password) auth.accept()
      else auth.reject(['password'])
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
    'Host local-fixture','  HostName 127.0.0.1','  User tester','  Port '+server.address().port,
    '  UserKnownHostsFile "'+known+'"','  GlobalKnownHostsFile none','  PreferredAuthentications password',
    '  IdentityAgent none','  PubkeyAuthentication no','',
  ].join('\r\n'), {mode:0o600})
  const config = await prepareConnectionConfig(file)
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
    if (process.env.DSH_TEST_ELECTRON && process.versions.electron) await writeFile('desktop-fixture.ok','ok')
  }
})
