import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { prepareConnectionConfig } from '../src/ssh-backend/config.ts'
import { DesktopSshError } from '../src/ssh-backend/errors.ts'
import { verifyWindowsSources } from '../src/ssh-backend/windows-acl.ts'
import { resolveSshPath } from '../src/ssh-backend/windows.ts'

function powershell(script, path) {
  const root = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows'
  const system = process.arch === 'ia32' && process.env.PROCESSOR_ARCHITEW6432 ? 'Sysnative' : 'System32'
  const executable = join(root, system, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const command = Buffer.from("$ErrorActionPreference = 'Stop'\n$path = $env:DSH_TEST_ACL_PATH\n" + script, 'utf16le')
  return execFileSync(executable, ['-NoProfile', '-NonInteractive', '-EncodedCommand', command.toString('base64')], {
    encoding: 'utf8', env: { ...process.env, DSH_TEST_ACL_PATH: path }, timeout: 10_000, windowsHide: true,
  }).trim()
}

test('Windows SSH snapshots isolate inherited ACLs and use a safe fallback for replaceable TEMP', {
  skip: process.platform !== 'win32', timeout: 60_000,
}, async t => {
  let stage = 'initialization'
  t.after(() => { if (process.env.CI && stage !== 'complete') console.log('::error::Windows ACL fixture failed during '+stage) })
  const root = await mkdtemp(join(process.env.LOCALAPPDATA || tmpdir(), 'DSH ACL 测试 '))
  t.after(() => rm(root, { recursive: true, force: true }))
  const loose = join(root, 'loose temp')
  const fallback = join(root, 'safe fallback')
  await mkdir(loose)
  await mkdir(fallback)
  const originalEnv = { TEMP: process.env.TEMP, LOCALAPPDATA: process.env.LOCALAPPDATA, USERPROFILE: process.env.USERPROFILE }
  t.after(() => {
    for (const [name, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })
  process.env.TEMP = loose
  process.env.LOCALAPPDATA = fallback
  process.env.USERPROFILE = fallback

  const grantEveryone = propagation => powershell(`
$acl = [IO.Directory]::GetAccessControl($path)
$sid = [Security.Principal.SecurityIdentifier]::new('S-1-1-0')
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'Modify',
  'ContainerInherit,ObjectInherit', '${propagation}', 'Allow'))
[IO.Directory]::SetAccessControl($path, $acl)
`, loose)
  stage = 'legacy snapshot'
  grantEveryone('InheritOnly')

  const source = join(root, 'config')
  const included = join(root, 'nested hosts')
  const legacy = join(loose, 'legacy snapshot')
  const legacyConfig = join(legacy, 'config')
  const legacyInclude = join(legacy, 'nested hosts')
  const includeLine = path => `Include "${path.replaceAll('\\', '/')}"\r\n`
  const include = includeLine(included)
  const host = 'Host private-acl-fixture\r\n  HostName 127.0.0.1\r\n  Port 2233\r\n  User tester\r\n'
  await mkdir(legacy)
  await writeFile(legacyConfig, includeLine(legacyInclude))
  await writeFile(legacyInclude, host)
  await writeFile(source, include)
  await writeFile(included, host)
  const ssh = resolveSshPath()
  const checkConfig = path => execFileSync(ssh, ['-G', '-T', '-F', path, 'private-acl-fixture'], {
    encoding: 'utf8', timeout: 10_000, windowsHide: true,
  })
  assert.throws(() => checkConfig(legacyConfig), error => /Bad owner or permissions/i.test(error.stderr ?? ''))

  async function checkSnapshot(expectedParent) {
    const snapshot = await prepareConnectionConfig(source)
    const directory = dirname(snapshot.path)
    try {
      assert.equal(dirname(directory), expectedParent)
      assert.equal(powershell(`
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [IO.Directory]::GetAccessControl($path)
if (-not $acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid) { exit 1 }
foreach ($acl in @($acl) + @([IO.Directory]::GetFiles($path) | ForEach-Object { [IO.File]::GetAccessControl($_) })) {
  $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
  if ($rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid -or $rules[0].AccessControlType -ne 'Allow' -or
      $rules[0].FileSystemRights -ne 'FullControl') { exit 1 }
}
'private'
`, directory), 'private')
      const output = checkConfig(snapshot.path)
      assert.match(output, /^hostname 127\.0\.0\.1\r?$/mi)
      assert.match(output, /^port 2233\r?$/mi)
      assert.match(output, /^user tester\r?$/mi)
    } finally {
      await snapshot.close()
    }
    await assert.rejects(lstat(directory), { code: 'ENOENT' })
  }

  stage = 'unsafe source'
  await assert.rejects(prepareConnectionConfig(legacyConfig), error =>
    error instanceof DesktopSshError && error.diagnostic?.detail === 'Windows OpenSSH · SSH config permissions')
  stage = 'source changed'
  await assert.rejects(verifyWindowsSources([{ path: included, digest: 'changed' }]), error =>
    error instanceof DesktopSshError && error.diagnostic?.detail === 'Windows OpenSSH · config changed')
  stage = 'protected snapshot'
  await checkSnapshot(loose)
  assert.equal(await readFile(source, 'utf8'), include)
  assert.equal(await readFile(included, 'utf8'), host)

  stage = 'fallback'
  grantEveryone('None')
  await checkSnapshot(fallback)
  stage = 'all parents unsafe'
  process.env.LOCALAPPDATA = loose
  process.env.USERPROFILE = loose
  await assert.rejects(prepareConnectionConfig(source), error =>
    error instanceof DesktopSshError && error.code === 'config-read-failed' &&
    error.diagnostic.detail === 'Windows OpenSSH · unsafe temporary directory')
  stage = 'snapshot cleanup'
  // These are also the simulated USERPROFILE, LOCALAPPDATA and TEMP. Windows
  // tools may create their own cache directories. Only plugin files are ours.
  for (const parent of [loose, fallback]) {
    const leftovers = (await readdir(parent)).filter(name => /^dsh-openssh-|^config$|^\d+$/i.test(name))
    assert.deepEqual(leftovers, [])
  }
  assert.equal(await readFile(legacyInclude, 'utf8'), host)
  stage = 'complete'
})
