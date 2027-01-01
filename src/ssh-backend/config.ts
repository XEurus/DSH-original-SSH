/** Read concrete OpenSSH aliases without evaluating configuration commands. */
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { glob, mkdtemp, open, realpath, rm, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { homedir, tmpdir, userInfo } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { DesktopSshError } from './errors.ts'
import type { SshConfigDevice } from './types.ts'
import { createWindowsSnapshotDirectory, verifyWindowsSources } from './windows-acl.ts'

const MAX_CONFIG_BYTES = 1024 * 1024
const MAX_FILES = 256
const MAX_DEPTH = 16
const SAFE_NAME = /^[a-z0-9_][a-z0-9_.-]{0,252}$/iu
const REPLACED_OPTIONS = new Set(['sendenv', 'setenv', 'remotecommand', 'sessiontype', 'forkafterauthentication',
  'stdinnull', 'knownhostscommand', 'localcommand', 'localforward', 'remoteforward', 'dynamicforward', 'clearallforwardings'])

function tokenize(line: string): string[] {
  const tokens: string[] = []
  let token = ''
  let quote: string | undefined
  for (let index = 0; index < line.length; index++) {
    const character = line.charAt(index)
    const next = line.charAt(index + 1)
    if (character === '\\' && /[\s"'\\#]/u.test(next)) {
      token += next
      index++
    } else if (quote !== undefined) {
      if (character === quote) quote = undefined
      else token += character
    } else if (character === '"' || character === "'") {
      quote = character
    } else if (character === '#' && token.length === 0) {
      break
    } else if (/\s/u.test(character)) {
      if (token.length > 0) tokens.push(token)
      token = ''
    } else {
      token += character
    }
  }
  if (quote !== undefined) return []
  if (token.length > 0) tokens.push(token)
  return tokens
}

function matchesPattern(alias: string, pattern: string): boolean {
  const host = alias.toLowerCase()
  const expression = pattern.toLowerCase()
  let index = 0
  let position = 0
  let wildcard = -1
  let retry = 0
  while (index < host.length) {
    if (expression[position] === '*') {
      wildcard = position++
      retry = index
    } else if (expression[position] === '?' || expression[position] === host[index]) {
      index++
      position++
    } else if (wildcard >= 0) {
      position = wildcard + 1
      index = ++retry
    } else {
      return false
    }
  }
  return /^\**$/u.test(expression.slice(position))
}

function matchesHost(alias: string, patterns: readonly string[]): boolean {
  let included = false
  for (const pattern of patterns) {
    const negated = pattern.startsWith('!')
    if (!matchesPattern(alias, negated ? pattern.slice(1) : pattern)) continue
    if (negated) return false
    included = true
  }
  return included
}

function includePattern(value: string, home: string, sshDirectory: string): string | undefined {
  const substituted = value.replace(/%[%du]|\$\{[A-Za-z_][A-Za-z0-9_]*\}/gu, (token) => {
    if (token === '%%') return '%'
    if (token === '%d') return home
    if (token === '%u') return userInfo().username
    return process.env[token.slice(2, -1)] ?? '\0'
  })
  if (substituted.includes('\0')) return undefined
  if (/^~[/\\]/u.test(substituted)) return join(home, substituted.slice(2))
  if (substituted.startsWith('~')) return undefined
  return isAbsolute(substituted) ? substituted : join(sshDirectory, substituted)
}

function includeFiles(pattern: string): AsyncIterable<string> | readonly string[] {
  return /[*?\[]/u.test(pattern) ? glob(pattern) : [pattern]
}

async function readConfigFile(canonical: string, sources?: { path: string; digest: string }[]): Promise<string | undefined> {
  const handle = await open(canonical, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) return undefined
    const uid = process.getuid?.()
    if (uid !== undefined && ((stat.uid !== uid && stat.uid !== 0) || (stat.mode & 0o022) !== 0)) {
      throw new DesktopSshError('config-read-failed')
    }
    const buffer = Buffer.alloc(MAX_CONFIG_BYTES + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length)
      if (bytesRead === 0) break
      length += bytesRead
    }
    if (length > MAX_CONFIG_BYTES) throw new DesktopSshError('config-read-failed')
    sources?.push({ path: canonical, digest: createHash('sha256').update(buffer.subarray(0, length)).digest('base64') })
    // PowerShell and Windows editors may save UTF-8 with a leading BOM.
    return buffer.subarray(0, length).toString().replace(/^\uFEFF/u, '')
  } finally {
    await handle.close()
  }
}

/** Discover concrete aliases from the SSH config and Include files in lexical expansion order.
 * @param configPath - Optional explicit OpenSSH user config used by both discovery and connection.
 * @returns Deduplicated aliases, or an empty list if the user has no configuration.
 */
export async function listConfigDevices(configPath?: string): Promise<readonly SshConfigDevice[]> {
  const home = homedir()
  const sshDirectory = join(home, '.ssh')
  const devices = new Map<string, SshConfigDevice>()
  let files = 0
  async function read(file: string, parents: ReadonlySet<string>, guards: readonly string[][]): Promise<void> {
    if (parents.size >= MAX_DEPTH) return
    if (++files > MAX_FILES) throw new DesktopSshError('config-read-failed')
    const canonical = await realpath(file).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return undefined
      throw error
    })
    if (canonical === undefined || parents.has(canonical)) return
    const contents = await readConfigFile(canonical)
    if (contents === undefined) return
    let conditionalMatch = false
    let hostPatterns: string[] | undefined
    for (const line of contents.split(/\r?\n/u)) {
      const directive = /^\s*(Host|Include|Match)(?:\s*=\s*|\s+)(.*)$/iu.exec(line)
      if (directive === null) continue
      const [, keyword = '', operands = ''] = directive
      const tokens = tokenize(operands)
      switch (keyword.toLowerCase()) {
        case 'host':
          conditionalMatch = false
          hostPatterns = tokens
          for (const alias of tokens) {
            if (SAFE_NAME.test(alias) && !devices.has(alias.toLowerCase()) && matchesHost(alias, tokens)
              && guards.every(patterns => matchesHost(alias, patterns))) devices.set(alias.toLowerCase(), { alias })
          }
          break
        case 'match':
          conditionalMatch = tokens.length !== 1 || tokens[0]?.toLowerCase() !== 'all'
          hostPatterns = undefined
          break
        case 'include':
          if (conditionalMatch) break
          for (const item of tokens) {
            const pattern = includePattern(item, home, sshDirectory)
            if (pattern === undefined) continue
            const paths: string[] = []
            for await (const path of includeFiles(pattern)) {
              if (paths.length >= MAX_FILES) throw new DesktopSshError('config-read-failed')
              paths.push(path)
            }
            const scope = hostPatterns === undefined ? guards : [...guards, hostPatterns]
            for (const path of paths.sort()) await read(path, new Set([...parents, canonical]), scope)
          }
          break
      }
    }
  }
  await read(configPath ?? join(sshDirectory, 'config'), new Set(), []).catch(() => {
    throw new DesktopSshError('config-read-failed')
  })
  return [...devices.values()]
}

/** Validate target fields at the main-process entry and pin manual network coordinates.
 * @param target - Selection received by the main process.
 * @param devices - Current concrete aliases from the local configuration.
 * @returns Destination and native OpenSSH arguments for the validated selection.
 */
export function resolveTarget(target: unknown, devices: readonly SshConfigDevice[]): { destination: string; options: string[] } {
  if (target === null || typeof target !== 'object' || !('kind' in target)) throw new DesktopSshError('invalid-target')
  if (target.kind === 'alias' && 'alias' in target && typeof target.alias === 'string' && SAFE_NAME.test(target.alias)) {
    const match = devices.find(({ alias }) => alias === target.alias)
    if (match !== undefined) return { destination: match.alias, options: [] }
  }
  if (target.kind === 'manual' && 'host' in target && typeof target.host === 'string') {
    const user = 'user' in target ? target.user : undefined
    const port = 'port' in target && target.port !== undefined ? target.port : 22
    const host = target.host.replace(/^\[([0-9a-f:]+)\]$/iu, '$1')
    if ((SAFE_NAME.test(host) || (isIP(host) === 6 && /^[0-9a-f:.]+$/iu.test(host)))
      && (user === undefined || (typeof user === 'string' && SAFE_NAME.test(user)))
      && typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535) {
      const options = [`-oHostname=${host}`, '-oCanonicalizeHostname=no', '-p', String(port)]
      if (user !== undefined) options.push('-l', user)
      return { destination: host, options }
    }
  }
  throw new DesktopSshError('invalid-target')
}

function configQuote(path: string): string {
  if (/[\r\n\0"]/u.test(path)) throw new DesktopSshError('config-read-failed')
  return '"' + (process.platform === 'win32' ? path.replaceAll('\\', '/') : path.replaceAll('\\', '\\\\')) + '"'
}

/** Snapshot the SSH configuration with private askpass settings and protected jump host defaults.
 * @param configPath - Optional explicit OpenSSH user configuration.
 * @returns The OpenSSH config file and a disposer for the private temporary directory.
 */
export async function prepareConnectionConfig(configPath?: string): Promise<{ path: string; close(): Promise<void> }> {
  const home = homedir()
  const userDir = join(home, '.ssh')
  const systemDir = process.platform === 'win32' ? join(process.env.ProgramData ?? 'C:\\ProgramData', 'ssh') : '/etc/ssh'
  const windows = process.platform === 'win32' ? await createWindowsSnapshotDirectory(tmpdir()) : undefined
  const sources: { path: string; digest: string }[] = []
  const directory = windows?.directory ?? await mkdtemp(join(tmpdir(), 'dsh-openssh-'))
  let files = 0
  const close = windows?.close ?? (async () => { await rm(directory, { force: true, recursive: true }).catch(() => undefined) })
  async function copy(file: string, includeDir: string, parents: ReadonlySet<string>): Promise<string | undefined> {
    if (parents.size >= MAX_DEPTH || ++files > MAX_FILES) throw new DesktopSshError('config-read-failed')
    const canonical = await realpath(file).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return undefined
      throw error
    })
    if (canonical === undefined || parents.has(canonical)) return undefined
    const source = await readConfigFile(canonical, windows ? sources : undefined)
    if (source === undefined) return undefined
    const destination = join(directory, String(files))
    const lines: string[] = []
    for (const line of source.split(/\r?\n/u)) {
      const directive = /^\s*([a-z]+)(?:\s*=\s*|\s+)(.*)$/iu.exec(line)
      const option = directive?.[1]?.toLowerCase()
      if (option !== undefined && REPLACED_OPTIONS.has(option)) continue
      if (option !== 'include') {
        lines.push(line)
        continue
      }
      for (const item of tokenize(directive?.[2] ?? '')) {
        const pattern = includePattern(item, home, includeDir)
        if (pattern === undefined) continue
        const paths: string[] = []
        for await (const path of includeFiles(pattern)) {
          if (paths.length >= MAX_FILES) throw new DesktopSshError('config-read-failed')
          paths.push(path)
        }
        for (const path of paths.sort()) {
          const included = await copy(path, includeDir, new Set([...parents, canonical]))
          if (included !== undefined) lines.push('Include ' + configQuote(included))
        }
      }
    }
    await writeFile(destination, lines.join('\n') + '\n', { mode: 0o600, flag: 'wx' })
    return destination
  }
  try {
    const user = await copy(configPath ?? join(userDir, 'config'), userDir, new Set())
    const system = configPath === undefined ? await copy(join(systemDir, 'ssh_config'), systemDir, new Set()) : undefined
    if (windows) await verifyWindowsSources(sources)
    const path = join(directory, 'config')
    const defaults = ['Host *', 'StrictHostKeyChecking ask', 'UpdateHostKeys no', 'VerifyHostKeyDNS no',
      'PermitLocalCommand no', 'ForwardAgent no', 'ForwardX11 no', 'ControlMaster no', 'ControlPath none',
      'ControlPersist no', 'LogLevel ERROR', 'BatchMode no', 'FingerprintHash sha256']
    for (const included of [user, system]) {
      if (included !== undefined) defaults.push('Host *', 'Include ' + configQuote(included))
    }
    await writeFile(path, defaults.join('\n') + '\n', { mode: 0o600, flag: 'wx' })
    return { path, close }
  } catch (error) {
    await close()
    if (error instanceof DesktopSshError) throw error
    throw new DesktopSshError('config-read-failed')
  }
}
