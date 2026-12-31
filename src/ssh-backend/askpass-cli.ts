/** Executable and Windows Node preload entry for OpenSSH's local askpass protocol. */
import { spawnSync } from 'node:child_process'
import { writeSync } from 'node:fs'
import { request } from 'node:http'

const preload = process.env.DSH_SSH_ASKPASS_PRELOAD_ENTRY
if (preload !== undefined) {
  // Node normalizes argv[1] as a path before running a preload, which can change the fingerprint.
  // The in-memory report retains the original argument. Exit here before Node loads it as code.
  process.report.excludeEnv = true
  const report = process.report.getReport()
  const header = 'header' in report ? report.header : undefined
  const argumentsFromOs = typeof header === 'object' && header !== null && 'commandLine' in header ? header.commandLine : undefined
  if (!Array.isArray(argumentsFromOs) || argumentsFromOs.length !== 2) process.exit(1)
  const question: unknown = argumentsFromOs[1]
  if (typeof question !== 'string') process.exit(1)
  const environment = { ...process.env }
  delete environment.DSH_SSH_ASKPASS_PRELOAD_ENTRY
  delete environment.NODE_OPTIONS
  const result = spawnSync(process.execPath, [preload, question], {
    env: environment, windowsHide: true, maxBuffer: 16384, timeout: 180_000,
  })
  if (result.status !== 0) process.exit(1)
  writeSync(1, result.stdout)
  process.exit(0)
}

const port = Number(process.env.DSH_SSH_ASKPASS_PORT)
const secret = process.env.DSH_SSH_ASKPASS_SECRET
const prompt = process.argv.at(-1)
const hint = process.env.SSH_ASKPASS_PROMPT ?? ''
if (!Number.isInteger(port) || port < 1 || port > 65535 || secret === undefined || !/^[a-z0-9_-]{43}$/iu.test(secret)
  || prompt === undefined || Buffer.byteLength(prompt) > 8192 || !/^(?:confirm|none)?$/u.test(hint)) process.exit(1)

const input = request({
  host: '127.0.0.1', port, method: 'POST', path: '/', agent: false,
  headers: { authorization: secret, 'x-ssh-askpass-hint': hint, 'content-length': Buffer.byteLength(prompt) },
}, (response) => {
  if (response.statusCode !== 200) process.exit(1)
  const chunks: Buffer[] = []
  let bytes = 0
  response.on('error', () => process.exit(1))
  response.on('data', (chunk: Buffer) => {
    bytes += chunk.length
    if (bytes > 16384) process.exit(1)
    chunks.push(chunk)
  })
  response.on('end', () => process.stdout.write(Buffer.concat([...chunks, Buffer.from('\n')]), () => process.exit(0)))
})
const deadline = setTimeout(() => input.destroy(), 180_000)
deadline.unref()
input.once('error', () => process.exit(1))
input.end(prompt)
