import { build } from 'esbuild'
import { rm, writeFile, readFile } from 'node:fs/promises'
await rm('lib', { recursive: true, force: true })
const compile = (entry, outfile, platform, format, options = {}) => build({
  entryPoints: ['src/' + entry + '.ts'], outfile: 'lib/' + outfile, platform, format, bundle: true,
  target: 'es2024', legalComments: 'inline', ...options,
})
await Promise.all([
  compile('host', 'index.js', 'node', 'esm', {
    banner: { js: "import {createRequire as makeRequire} from 'node:module'; const require = makeRequire(import.meta.url);" },
    define: { 'process.env.WS_NO_BUFFER_UTIL': 'true', 'process.env.WS_NO_UTF_8_VALIDATE': 'true' }
  }),
  compile('ssh-backend/askpass-cli', 'askpass.cjs', 'node', 'cjs'),
  compile('remote', 'remote.js', 'browser', 'iife'),
  compile('client', 'client.js', 'browser', 'cjs', {
    external: ['react'],
    banner: { js: 'window.__ModuleLoader__.load({id:"dsh-ssh-devices",factory:(require)=>{const module={exports:{}};const exports=module.exports;' },
    footer: { js: 'return module.exports;}});' }
  })
])
await writeFile('NOTICE', `DSH original SSH (dsh-ssh-devices)
This plugin is licensed under GNU GPL version 3 only, without warranty.
See LICENSE for the full terms. The plugin source and build script are included.
Project and corresponding source: https://github.com/XEurus/DSH-original-SSH

DeepSeek Harness: https://github.com/deepseek-ai/deepseek-harness
The original MIT notice is preserved in licenses/DeepSeek-MIT.txt.

Bundled library: ws (MIT)
https://github.com/websockets/ws
` + await readFile('node_modules/ws/LICENSE', 'utf8'))
