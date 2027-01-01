import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWorkspaces } from '../src/ssh-ui/workspaces.ts'

// Model the iframe boundaries without loading a Desktop or contacting an SSH host.
test('hidden workspaces stay mounted, cannot open the picker and never receive other device labels', t => {
  const frames = []
  function createElement(tag) {
    const node = Object.assign(new EventTarget(), {
      append() {}, setAttribute() {}, focus() {}, attachShadow: () => createElement('root'),
      remove() { this.removed = true },
    })
    if (tag === 'iframe') {
      node.sandbox = {}
      node.messages = []
      node.contentWindow = { postMessage: (data, origin) => node.messages.push({ data, origin }) }
      frames.push(node)
    }
    return node
  }
  globalThis.document = {
    body: createElement('body'), documentElement: { lang: 'zh' },
    createElement, createElementNS: (_, tag) => createElement(tag),
  }
  globalThis.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout })
  let opens = 0
  const ready = []
  const pages = createWorkspaces({ open: () => opens++, ready: id => ready.push(id), failed: assert.fail })
  t.after(() => { pages.dispose(); delete globalThis.window; delete globalThis.document })
  function message(frame, type, origin = new URL(frame.src).origin) {
    window.dispatchEvent(Object.assign(new Event('message'), { source: frame.contentWindow, origin, data: { type } }))
  }
  for (const id of [1, 2]) {
    const origin = 'http://dsh-' + String(id).repeat(32) + '.localhost:12345'
    pages.workspace({ id, origin, launchUrl: origin + '/.dsh-ssh-devices/launch/' + 'a'.repeat(43) })
    const frame = frames[id - 1]
    assert.equal(frame.inert, true)
    message(frame, 'dsh-ssh-ready')
    pages.show(id)
    pages.update({ phase: 'connected', label: 'device-' + id })
  }
  const [a, b] = frames
  assert.equal(a.inert, true)
  assert.equal(b.inert, false)
  message(a, 'dsh-ssh-open')
  message(b, 'dsh-ssh-open', new URL(a.src).origin)
  assert.equal(opens, 0)
  pages.local()
  pages.update({ phase: 'local' })
  message(b, 'dsh-ssh-open')
  assert.equal(opens, 0)
  assert.ok(frames.every(frame => frame.inert && !frame.removed))
  pages.show(1)
  message(a, 'dsh-ssh-ready')
  pages.update({ phase: 'connected', label: 'device-1' })
  message(a, 'dsh-ssh-open')
  assert.equal(opens, 1)
  assert.deepEqual(ready, [1, 2])
  assert.deepEqual(a.messages.map(m => m.data.label), ['device-1', 'device-1'])
  assert.deepEqual(b.messages.map(m => m.data.label), ['device-2'])
  pages.remove(2)
  assert.equal(b.removed, true)
  assert.equal(a.inert, false)
  pages.clear()
  assert.equal(a.removed, true)
})
