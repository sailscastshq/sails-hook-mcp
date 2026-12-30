'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const guardServer = require('../lib/guard-server')
test('cancelled custom callbacks retain execution capacity until work actually settles', async () => {
  // Test guard capacity independently of SDK disconnect/framing timing.
  class FakeServer {
    registerTool(name, config, callback) {
      this[name] = callback
    }
  }
  const running = new Set()
  const first = new AbortController()
  const second = new AbortController()
  const options = { maxConcurrentRequests: 1, maxResponseBytes: 1000 }
  const First = guardServer(FakeServer, options, first.signal, running)
  const Second = guardServer(FakeServer, options, second.signal, running)
  const server = new First()
  const later = new Second()
  let finish
  server.registerTool(
    'slow',
    {},
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  later.registerTool('next', {}, () => ({ ok: true }))
  const pending = server.slow()
  assert.equal(running.size, 1)
  first.abort()
  await assert.rejects(later.next(), /unavailable/)
  assert.equal(running.size, 1)
  finish({ ok: true })
  await assert.rejects(pending, /could not be completed/)
  assert.equal(running.size, 0)
  assert.deepEqual(await later.next(), { ok: true })
})
