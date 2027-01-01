/** Per-connection OpenSSH askpass broker and executable selection. */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DesktopSshError } from './errors.ts'
import type { SshPrompt } from './types.ts'

/** Trusted Electron integration for one OpenSSH process and its native jump processes. */
export interface AskpassOptions {
  readonly askpassPath?: string
  readonly askpassArgs?: readonly string[]
  readonly prompt?: (prompt: SshPrompt, signal: AbortSignal) => Promise<string | boolean | undefined>
}

function shellQuote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'"
}

export function parsePrompt(text: string, hint: string, host: string): SshPrompt | undefined {
  const confirmation = /Are you sure you want to continue connecting \(yes\/no(?:\/\[fingerprint\])?\)\?\s*$/u
  if (hint === 'confirm' || confirmation.test(text)) {
    const description = /^The authenticity of host '([^'\r\n]+)' can't be established\.\r?\n/u.exec(text)?.[1] ?? ''
    const authenticity = /^([a-z0-9_.:[\]%-]+)(?: \([a-z0-9_.:[\]%-]+\))?$/iu.exec(description)
    const key = /^([a-z0-9_-]+) key fingerprint is:? (SHA256:[a-z0-9+/]{43})\.?[ \t]*$/imu.exec(text)
    if ((hint !== '' && hint !== 'confirm') || authenticity?.[1] === undefined || key?.[1] === undefined
      || key[2] === undefined || !confirmation.test(text)) return undefined
    return { kind: 'host-key', keyType: key[1], fingerprint: key[2], host: authenticity[1] }
  }
  const safeText = text.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, ' ').slice(0, 500)
  if (hint === 'none') return undefined
  if (/^Enter passphrase for (?:key |the key)/iu.test(text)) return { kind: 'passphrase', host, message: 'SSH private key passphrase' }
  if (/\bpassword:\s*$/iu.test(text)) return { kind: 'password', host, message: safeText }
  return { kind: 'challenge', host, message: safeText }
}

/** Start a local askpass endpoint that stops serving immediately on cancellation.
 * @param options - Main-process executable and prompt handler.
 * @param host - Selected OpenSSH destination for the trusted prompt.
 * @param signal - Lifetime of this SSH attempt.
 * @returns OpenSSH environment overrides and an idempotent cleanup function.
 */
export async function startAskpass(options: AskpassOptions, host: string, signal: AbortSignal): Promise<{
  env: NodeJS.ProcessEnv
  close(): Promise<void>
}> {
  const executable = options.askpassPath
  const prompt = options.prompt
  if (executable === undefined || prompt === undefined) {
    return { env: { SSH_ASKPASS_REQUIRE: 'never' }, close: async () => {} }
  }
  const args = options.askpassArgs ?? []
  let program = executable
  let directory: string | undefined
  const env: NodeJS.ProcessEnv = { SSH_ASKPASS_REQUIRE: 'force', DISPLAY: 'dsh-desktop' }
  const secret = randomBytes(32).toString('base64url')
  const secretBytes = Buffer.from(secret)
  const abort = new AbortController()
  const lifetime = AbortSignal.any([signal, abort.signal])
  let asking = false
  const server = createServer({ requestTimeout: 5_000, headersTimeout: 5_000, maxHeaderSize: 8192 }, (request, response) => {
    const supplied = Buffer.from(request.headers.authorization ?? '')
    if (lifetime.aborted || asking || request.method !== 'POST' || request.url !== '/'
      || supplied.length !== secretBytes.length || !timingSafeEqual(supplied, secretBytes)) {
      response.writeHead(403).end()
      return
    }
    const chunks: Buffer[] = []
    let bytes = 0
    request.on('error', () => response.destroy())
    request.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > 8192) request.destroy()
      else chunks.push(chunk)
    })
    request.on('end', () => {
      if (asking || lifetime.aborted || !request.complete) {
        response.writeHead(403).end()
        return
      }
      const questionLifetime = new AbortController()
      const promptSignal = AbortSignal.any([lifetime, questionLifetime.signal])
      response.once('close', () => { questionLifetime.abort() })
      const question = parsePrompt(Buffer.concat(chunks).toString(), String(request.headers['x-ssh-askpass-hint'] ?? ''), host)
      if (question === undefined) {
        response.writeHead(400).end()
        return
      }
      asking = true
      void Promise.resolve().then(() => prompt(question, promptSignal)).then((answer) => {
        if (response.destroyed || promptSignal.aborted) return
        if (question.kind === 'host-key') {
          response.writeHead(200).end(answer === true ? 'yes' : 'no')
        } else if (typeof answer === 'string' && answer.length <= 4096 && !/[\0\r\n]/u.test(answer)) {
          response.writeHead(200).end(answer)
        } else {
          response.writeHead(403).end()
        }
      }).catch(() => response.destroy()).finally(() => { asking = false })
    })
  })
  let disposed: Promise<void> | undefined
  const dispose = () => disposed ??= cleanup()
  async function cleanup() {
    abort.abort()
    signal.removeEventListener('abort', cancel)
    await new Promise<void>((resolve) => {
      server.close(() => { resolve() })
      server.closeAllConnections()
    })
    if (directory !== undefined) await rm(directory, { force: true, recursive: true }).catch(() => undefined)
  }
  function cancel() { void dispose() }
  try {
    if (args.length > 0) {
      env.ELECTRON_RUN_AS_NODE = '1'
      if (process.platform === 'win32') {
        // Windows OpenSSH starts an executable directly and supplies only the prompt argument.
        const [entry] = args
        if (args.length !== 1 || entry === undefined || /[\r\n"]/u.test(entry)) throw new DesktopSshError('ssh-failed')
        env.NODE_OPTIONS = `--require="${entry.replaceAll('\\', '/')}"`
        env.DSH_SSH_ASKPASS_PRELOAD_ENTRY = entry
      } else {
        directory = await mkdtemp(join(tmpdir(), 'dsh-askpass-'))
        program = join(directory, 'askpass')
        await writeFile(program, `#!/bin/sh\nexec ${[executable, ...args].map(shellQuote).join(' ')} "$@"\n`, { mode: 0o700, flag: 'wx' })
      }
    }
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    if (lifetime.aborted || address === null || typeof address === 'string') throw new DesktopSshError('cancelled')
    signal.addEventListener('abort', cancel, { once: true })
    env.SSH_ASKPASS = program
    env.DSH_SSH_ASKPASS_PORT = String(address.port)
    env.DSH_SSH_ASKPASS_SECRET = secret
    return { env, close: dispose }
  } catch (error) {
    await dispose()
    throw error
  }
}
