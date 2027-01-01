/** Device preferences belong to the local Desktop profile, never to a remote workspace. */
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { resolveTarget } from './ssh-backend/config.ts'
import type { DeviceTarget } from './ssh-device-api.ts'
import { deviceTarget, validLabel } from './ssh-device-policy.ts'

export interface SavedDevice {
  target: DeviceTarget
  label?: string
  autoConnect: boolean
  lastConnectedAt: number
}

export interface DeviceStore {
  load(onInvalid?: () => void): Promise<readonly SavedDevice[]>
  put(record: SavedDevice): Promise<void>
  remove(target: DeviceTarget): Promise<void>
}

// Alias discovery remains a separate check at connection time, including after a restart.
export function deviceKey(target: DeviceTarget): string {
  const args = resolveTarget(target, target.kind === 'alias' ? [{ alias: target.alias }] : [])
  return target.kind === 'alias' ? 'alias:' + target.alias : JSON.stringify(args)
}

function filename(target: DeviceTarget): string {
  return createHash('sha256').update(deviceKey(target)).digest('hex') + '.json'
}

// Project both reads and writes onto a narrow schema. Never serialize a full IPC
// message, OpenSSH challenge, environment, launch URL or authentication response.
function record(value: unknown): SavedDevice {
  if (!value || typeof value !== 'object') throw Error('Invalid saved device')
  const { target, label, autoConnect, lastConnectedAt } = value as Partial<SavedDevice>
  const selected = deviceTarget(target)
  if (!selected || (label !== undefined && !validLabel(label)) || typeof autoConnect !== 'boolean'
      || typeof lastConnectedAt !== 'number' || !Number.isSafeInteger(lastConnectedAt) || lastConnectedAt < 0) {
    throw Error('Invalid saved device')
  }
  return { target: selected, ...(label?.trim() ? { label: label.trim() } : {}), autoConnect, lastConnectedAt }
}

async function checkPath(path: string, directory: boolean) {
  const info = await lstat(path)
  if (!(directory ? info.isDirectory() : info.isFile() && info.size <= 8192)
      || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o022) !== 0))) {
    throw Error('Unsafe saved device path')
  }
}

function defaultDirectory() {
  const home = process.env.DSH_HOME
  return join(home && isAbsolute(home) ? home : join(homedir(), '.dsh'), 'dsh-ssh-devices', 'devices')
}

/** Each target has an atomic file so updates in other windows cannot replace unrelated entries. */
export function createDeviceStore(directory = defaultDirectory()): DeviceStore {
  let tail = Promise.resolve()
  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = tail.then(operation)
    tail = result.then(() => {}, () => {})
    return result
  }
  return {
    load: onInvalid => enqueue(async () => {
      try {
        await checkPath(directory, true)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw error
      }
      const devices: SavedDevice[] = []
      for (const name of await readdir(directory)) {
        if (!/^[a-f0-9]{64}\.json$/u.test(name)) continue
        const path = join(directory, name)
        try {
          await checkPath(path, false)
          const raw = JSON.parse(await readFile(path, 'utf8'))
          const saved = record(raw)
          if (raw.version !== 1 || filename(saved.target) !== name) throw Error('Invalid saved device file')
          devices.push(saved)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
          // Keep healthy rows available without replacing an unreadable file.
          if (!onInvalid) throw error
          onInvalid()
        }
      }
      return devices.sort((a, b) => b.lastConnectedAt - a.lastConnectedAt)
    }),
    put: input => enqueue(async () => {
      const saved = record(input)
      const path = join(directory, filename(saved.target))
      await mkdir(directory, { recursive: true, mode: 0o700 })
      await checkPath(directory, true)
      const temp = join(directory, randomUUID() + '.tmp')
      try {
        await writeFile(temp, JSON.stringify({ version: 1, ...saved }) + '\n', { mode: 0o600, flag: 'wx' })
        await rename(temp, path)
      } finally {
        await rm(temp, { force: true })
      }
    }),
    remove: target => enqueue(async () => {
      try {
        await checkPath(directory, true)
        await rm(join(directory, filename(target)), { force: true })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }),
  }
}
