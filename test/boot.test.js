'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { Sails } = require('sails')
const path = require('node:path')
for (const [label, policies] of [
  ['missing', {}],
  ['permissive', { 'mcp/handle': true }],
  ['wildcard only', { '*': 'is-mcp-authenticated' }],
  ['empty', { 'mcp/handle': [] }],
])
  test('enabled MCP fails lift with ' + label + ' policy mapping', async () => {
    const app = new Sails()
    await assert.rejects(
      new Promise((resolve, reject) =>
        app.lift(
          {
            appPath: path.join(__dirname, 'fixtures'),
            port: '0',
            host: '127.0.0.1',
            environment: 'test',
            log: { level: 'silent' },
            globals: false,
            hooks: {
              grunt: false,
              orm: false,
              sockets: false,
              pubsub: false,
              mcp: require('..'),
            },
            policies,
            mcp: { enabled: true, allowedHosts: ['127.0.0.1'] },
          },
          (error) => (error ? reject(error) : resolve()),
        ),
      ),
      /MCP requires an explicit named/,
    )
    await new Promise((resolve) => app.lower(resolve))
  })
test('unknown named policy is rejected by resolver', () => {
  assert.throws(
    () =>
      require('../lib/policies').resolve({
        config: { policies: { 'mcp/handle': ['missing'] } },
        hooks: { policies: { middleware: {} } },
      }),
    /unknown policy/,
  )
})
