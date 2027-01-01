import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { resolveSshPath } from '../src/ssh-backend/windows.ts'
import { listConfigDevices, prepareConnectionConfig } from '../src/ssh-backend/config.ts'

test('system ssh -G accepts Windows BOM, CRLF and quoted Include in a Unicode directory', async t=>{
  const root = await mkdtemp(join(tmpdir(),'DSH 测试 '))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const file = join(root,'config')
  const sub = join(root,'cloud hosts')
  await writeFile(file,'\uFEFFInclude "'+sub.replaceAll('\\','/')+'"\r\n',{mode:0o600})
  await writeFile(sub,'\uFEFFHost test-device\r\n  HostName 127.0.0.1\r\n  Port 2233\r\n  User tester\r\n',{mode:0o600})
  assert.deepEqual(await listConfigDevices(file),[{alias:'test-device'}])
  const snapshot = await prepareConnectionConfig(file)
  t.after(snapshot.close)
  const ssh = resolveSshPath()
  if (process.platform === 'win32') assert.ok(isAbsolute(ssh))
  const output = execFileSync(ssh,['-G','-T','-F',snapshot.path,'test-device'],{encoding:'utf8',windowsHide:true})
  assert.match(output,/^hostname 127\.0\.0\.1\r?$/mi)
  assert.match(output,/^port 2233\r?$/mi)
  assert.match(output,/^user tester\r?$/mi)
})
