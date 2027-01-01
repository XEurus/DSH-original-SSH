import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, rm } from 'node:fs/promises'
import { win32 } from 'node:path'
import { promisify } from 'node:util'
import { DesktopSshError } from './errors.ts'

const run = promisify(execFile)
const DRIVE_PATH = /^[a-z]:[\\/]/iu

// Paths travel as data via the environment or stdin, never as PowerShell source.
const ACL_HELPER = String.raw`
$ErrorActionPreference = 'Stop'
try {
  $path = $env:DSH_SSH_SNAPSHOT_DIRECTORY
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  # Current user, SYSTEM, Administrators, and TrustedInstaller.
  $trusted = @($sid.Value, 'S-1-5-18', 'S-1-5-32-544',
    'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
  $sections = [Security.AccessControl.AccessControlSections]'Access,Owner'
  function Assert-TrustedAcl($security, $mask) {
    $descriptor = [Security.AccessControl.RawSecurityDescriptor]::new($security.GetSecurityDescriptorBinaryForm(), 0)
    if ($descriptor.Owner.Value -notin $trusted -or $null -eq $descriptor.DiscretionaryAcl) { exit 2 }
    foreach ($ace in $descriptor.DiscretionaryAcl) {
      if ($ace.AceFlags.HasFlag([Security.AccessControl.AceFlags]::InheritOnly)) { continue }
      if ($ace -isnot [Security.AccessControl.QualifiedAce]) { exit 2 }
      if ($ace.SecurityIdentifier.Value -eq 'S-1-3-4') { continue } # OWNER RIGHTS refers to the checked owner.
      # DELETE, DELETE_CHILD, WRITE_DAC, WRITE_OWNER, writes to reparse metadata, GENERIC_WRITE and GENERIC_ALL.
      if ($ace.AceQualifier -eq 'AccessAllowed' -and ($ace.AccessMask -band $mask) -ne 0 -and
          $ace.SecurityIdentifier.Value -notin $trusted) { exit 2 }
    }
  }

  # Re-check the exact bytes copied from every original file before giving the
  # snapshot to ssh. A private snapshot must not hide an unsafe original ACL.
  if ($env:DSH_SSH_VERIFY_SOURCES -eq '1') {
    $hash = [Security.Cryptography.SHA256]::Create()
    $count = [int][Console]::ReadLine()
    if ($count -lt 1 -or $count -gt 256) { exit 1 }
    for ($i = 0; $i -lt $count; $i++) {
      $file = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))
      $expected = [Console]::ReadLine()
      $stream = [IO.File]::OpenRead($file)
      try {
        Assert-TrustedAcl ($stream.GetAccessControl()) 0x500d0156
        if ($stream.Length -gt 1048576 -or [Convert]::ToBase64String($hash.ComputeHash($stream)) -cne $expected) { exit 4 }
      } finally { $stream.Dispose() }
    }
    exit 0
  }

  $directory = [IO.FileAttributes]::Directory
  $reparsePoint = [IO.FileAttributes]::ReparsePoint
  function Test-PlainDirectory($candidate) {
    $attributes = [IO.File]::GetAttributes($candidate)
    return $attributes.HasFlag($directory) -and -not $attributes.HasFlag($reparsePoint)
  }
  $inheritance = [Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'
  $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($path))
  if ($drive.DriveType -notin @('Fixed', 'Removable')) { exit 2 }

  # A parent's DELETE_CHILD right can bypass the new directory's DACL.
  # Walk from the drive root so other users cannot swap an unchecked ancestor.
  $parents = [Collections.Generic.Stack[string]]::new()
  for ($parent = [IO.Path]::GetDirectoryName($path); $parent; $parent = [IO.Path]::GetDirectoryName($parent)) {
    $parents.Push($parent)
  }
  foreach ($parent in $parents) {
    if (-not (Test-PlainDirectory $parent)) { exit 2 }
    $security = [IO.Directory]::GetAccessControl($parent, $sections)
    Assert-TrustedAcl $security 0x500d0152
  }

  if ([IO.Directory]::Exists($path) -or [IO.File]::Exists($path)) { exit 3 }
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetOwner($sid)
  $acl.SetAccessRuleProtection($true, $false)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', $inheritance, 'None', 'Allow'))
  [void][IO.Directory]::CreateDirectory($path, $acl)

  # CreateDirectory also succeeds for an existing directory. Check the result before Node writes files.
  if (-not (Test-PlainDirectory $path)) { exit 3 }
  $actual = [IO.Directory]::GetAccessControl($path, $sections)
  $rules = $actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
  if (-not $actual.AreAccessRulesProtected -or $actual.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid -or
      $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid -or $rules[0].AccessControlType -ne 'Allow' -or
      $rules[0].FileSystemRights -ne 'FullControl' -or $rules[0].InheritanceFlags -ne $inheritance -or
      $rules[0].PropagationFlags -ne 'None' -or $rules[0].IsInherited) { exit 3 }
} catch {
  [Console]::Out.WriteLine(('ACL {0} {1}' -f $_.InvocationInfo.ScriptLineNumber, $_.Exception.GetBaseException().GetType().Name))
  exit 1
}
`

// PowerShell errors can include local paths and account names. Keep only the
// script position and exception class emitted by our own handler.
function aclFailure(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown'
  const output = 'stdout' in error ? String(error.stdout).trim() : ''
  if (/^ACL [0-9]{1,3} [A-Za-z]{1,64}Exception$/u.test(output)) return output
  const code = 'code' in error ? String(error.code) : ''
  return /^(?:[0-9]{1,10}|EACCES|EPERM|ENOENT|ERR_CHILD_PROCESS_STDIO_MAXBUFFER)$/u.test(code) ? 'exit ' + code : 'unknown'
}

function snapshotError(reason: string): DesktopSshError {
  return new DesktopSshError('config-read-failed', {
    zh: '无法为临时 SSH 配置创建仅当前用户可访问的 Windows 目录。',
    en: 'Could not create a Windows SSH configuration directory accessible only to the current user.',
    detail: 'Windows OpenSSH · ' + reason,
  })
}

function runAclCheck(directory: string, sources?: string) {
  const root = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows'
  if (!DRIVE_PATH.test(root)) throw snapshotError('invalid Windows PowerShell location')
  const system = process.arch === 'ia32' && process.env.PROCESSOR_ARCHITEW6432 ? 'Sysnative' : 'System32'
  const powershell = win32.join(root, system, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const check = run(powershell, ['-NoProfile', '-NonInteractive', '-Command', ACL_HELPER], {
    cwd: root, env: { ...process.env, DSH_SSH_SNAPSHOT_DIRECTORY: directory, DSH_SSH_VERIFY_SOURCES: sources ? '1' : '0' },
    windowsHide: true, timeout: 10_000, maxBuffer: 4096,
  })
  check.child.stdin?.on('error', () => { /* An early rejection closes the input pipe. */ })
  check.child.stdin?.end(sources)
  return check
}

export async function verifyWindowsSources(sources: readonly { path: string; digest: string }[]): Promise<void> {
  if (!sources.length) return
  const input = [String(sources.length), ...sources.flatMap(({ path, digest }) =>
    [Buffer.from(path).toString('base64'), digest])].join('\n') + '\n'
  try {
    await runAclCheck('', input)
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code === 2) throw new DesktopSshError('config-read-failed', {
      zh: '原始 SSH 配置或 Include 文件的所有者或写入权限不安全。请检查源文件权限',
      en: 'Check ownership and write permissions on the original config and its Include files.',
      detail: 'Windows OpenSSH · SSH config permissions',
    })
    throw new DesktopSshError('config-read-failed', {
      zh: '无法核对原始 SSH 配置，请检查文件是否可读、是否刚被修改，然后重试',
      en: 'Could not verify the original SSH configuration. Check for changes or read errors and retry.',
      detail: code === 4 ? 'Windows OpenSSH · config changed' : 'Windows OpenSSH · config verification failed · ' + aclFailure(error),
    })
  }
}

export async function createWindowsSnapshotDirectory(temp: string): Promise<{ directory: string; close(): Promise<void> }> {
  const parents = new Map<string, string>()
  for (const value of [temp, process.env.LOCALAPPDATA, process.env.USERPROFILE]) {
    if (value === undefined || !DRIVE_PATH.test(value)) continue
    const parent = win32.resolve(value)
    parents.set(parent.toLowerCase(), parent)
  }
  const failures = new Set<string>()
  for (const parent of parents.values()) {
    const directory = win32.join(parent, 'dsh-openssh-' + randomUUID())
    try {
      await runAclCheck(directory)
      const original = await lstat(directory, { bigint: true })
      if (!original.isDirectory()) throw snapshotError('temporary directory was replaced')
      const close = async () => {
        try {
          const current = await lstat(directory, { bigint: true })
          if (current.isDirectory() && current.dev === original.dev && current.ino === original.ino) {
            await rm(directory, { force: true, recursive: true, maxRetries: 2 })
          }
        } catch {
          // Cleanup is best-effort and can be retried by calling close again.
        }
      }
      return { directory, close }
    } catch (error) {
      if (error instanceof DesktopSshError) throw error
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      if (code === 'ENOENT' && error instanceof Error && 'syscall' in error && error.syscall !== 'lstat') {
        throw snapshotError('Windows PowerShell unavailable')
      }
      if (error instanceof Error && 'killed' in error && error.killed) throw snapshotError('snapshot ACL check timed out')
      failures.add(code === 2 ? 'unsafe temporary directory'
        : code === 3 ? 'snapshot ACL verification failed' : 'snapshot ACL setup failed · ' + aclFailure(error))
    }
  }
  throw snapshotError([...failures].join(' · ') || 'no local temporary directory')
}
