'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const normalize = require('../lib/config')
const defaults = require('..')({}).defaults.mcp
const selected = {
  name: 'read',
  action: 'records/list',
  effect: 'read',
  scopes: ['records:read'],
}
test('installing the hook is disabled with an empty allowlist', () => {
  assert.equal(defaults.enabled, false)
  assert.deepEqual(normalize(defaults), [])
})
for (const [label, change] of [
  ['wildcard action', { action: 'records/*' }],
  ['case folding', { action: 'Records/list' }],
  ['path traversal', { action: '../list' }],
  ['effect omission', { effect: undefined }],
  ['implicit writes', { effect: 'write' }],
  ['truthy write flag', { effect: 'write', allowWrite: 'true' }],
  ['scope omission', { scopes: [] }],
  ['scope text', { scopes: 'records:read' }],
  ['unknown config field', { allowWrites: true }],
  ['open schema', { inputSchema: { type: 'object' } }],
])
  test(`rejects ${label}`, () =>
    assert.throws(
      () => normalize({ ...defaults, tools: [{ ...selected, ...change }] }),
      /Invalid mcp configuration/,
    ))
test('rejects duplicate tool names and actions', () => {
  assert.throws(() => normalize({ ...defaults, tools: [selected, selected] }))
  assert.throws(() =>
    normalize({
      ...defaults,
      tools: [selected, { ...selected, name: 'another' }],
    }),
  )
})
test('writes require an explicit effect and literal allowWrite: true', () => {
  assert.equal(
    normalize({
      ...defaults,
      tools: [{ ...selected, effect: 'write', allowWrite: true }],
    })[0].effect,
    'write',
  )
})
test('registry defensively copies scopes and schemas', () => {
  const source = {
    ...selected,
    scopes: ['records:read'],
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  }
  const [result] = normalize({ ...defaults, tools: [source] })
  source.scopes.push('records:write')
  source.inputSchema.properties.owner = { type: 'string' }
  assert.deepEqual(result.scopes, ['records:read'])
  assert.deepEqual(result.inputSchema.properties, {})
})
test('enabled endpoint rejects absent authenticators, wildcard hosts and nonexact origins', () => {
  const configured = {
    ...defaults,
    enabled: true,
    authenticate() {},
    prepareRequest() {},
    allowedHosts: ['app.example'],
    allowedOrigins: [],
  }
  for (const override of [
    { authenticate: undefined },
    { prepareRequest: undefined },
    { allowedHosts: ['*'] },
    { allowedOrigins: ['https://app.example/path'] },
    { timeoutMs: 0 },
  ])
    assert.throws(() => normalize({ ...configured, ...override }))
})

test('custom factory mode is explicit, mutually exclusive and does not require virtual action wiring', () => {
  const config = {
    ...defaults,
    enabled: true,
    mount: 'middleware',
    createServer() {},
    authenticate() {},
    getRequestPolicy: () => ({
      allowedHosts: ['app.example'],
      allowedOrigins: [],
    }),
  }
  assert.deepEqual(normalize(config), [])
  assert.throws(
    () => normalize({ ...config, tools: [selected] }),
    /cannot be combined/,
  )
  assert.throws(
    () => normalize({ ...config, createServer: undefined }),
    /requires a custom/,
  )
  assert.throws(
    () => normalize({ ...config, getRequestPolicy: 'invalid' }),
    /must be a function/,
  )
})
