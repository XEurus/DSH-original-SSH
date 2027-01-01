import { statSync } from 'node:fs'
import { win32 } from 'node:path'
import { spawnError } from './diagnostics.ts'

/** Prefer the Windows client that understands native paths, user profiles and ssh-agent.
 * Search only absolute PATH entries if the optional Windows feature is absent.
 */
export function resolveSshPath(): string {
  if (process.platform !== 'win32') return 'ssh'
  const root = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows'
  const system = process.arch === 'ia32' && process.env.PROCESSOR_ARCHITEW6432 ? 'Sysnative' : 'System32'
  const directories = [win32.join(root, system, 'OpenSSH'), ...(process.env.PATH ?? '').split(';')]
  for (const directory of directories) {
    const path = directory.trim().replace(/^"(.*)"$/u, '$1')
    if (!/^[a-z]:[\\/]/iu.test(path)) continue
    const client = win32.join(path, 'ssh.exe')
    try {
      if (statSync(client, {throwIfNoEntry: false})?.isFile()) return client
    } catch {
      // An inaccessible PATH entry should not hide a later installation.
    }
  }
  throw spawnError(Object.assign(new Error(), {code: 'ENOENT'}))
}
