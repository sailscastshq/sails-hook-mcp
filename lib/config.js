'use strict'
const { randomUUID } = require('node:crypto')
const fail = (message) => {
  throw new Error(`Invalid mcp configuration: ${message}`)
}
function validateRequestPolicy(policy) {
  if (!policy || typeof policy !== 'object') fail('expected a request policy')
  if (
    !Array.isArray(policy.allowedHosts) ||
    !policy.allowedHosts.length ||
    policy.allowedHosts.some(
      (h) => typeof h !== 'string' || !h || /[\s/*]/.test(h),
    )
  )
    fail('allowedHosts must contain exact Host values')
  if (
    !Array.isArray(policy.allowedOrigins) ||
    policy.allowedOrigins.some((o) => {
      try {
        return new URL(o).origin !== o
      } catch {
        return true
      }
    })
  )
    fail('allowedOrigins must contain exact origins')
  if (
    policy.challenge !== undefined &&
    (typeof policy.challenge !== 'string' ||
      !policy.challenge ||
      /[\r\n]/.test(policy.challenge))
  )
    fail('invalid authentication challenge')
  return policy
}

module.exports = function normalize(options) {
  if (!options || typeof options !== 'object') fail('expected an object')
  if (typeof options.enabled !== 'boolean') fail('enabled must be a boolean')
  const tools = options.tools
  if (!Array.isArray(tools)) fail('tools must be an array')
  const names = new Set()
  const actions = new Set()
  const entries = tools.map((tool) => {
    if (!tool || typeof tool !== 'object' || Array.isArray(tool))
      fail('invalid tool')
    for (const key of Object.keys(tool)) {
      if (
        ![
          'name',
          'action',
          'description',
          'effect',
          'allowWrite',
          'scopes',
          'inputSchema',
        ].includes(key)
      )
        fail(`unknown tool field ${key}`)
    }
    if (
      typeof tool.name !== 'string' ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(tool.name || '') ||
      names.has(tool.name)
    )
      fail('invalid or duplicate tool name')
    if (
      typeof tool.action !== 'string' ||
      !/^[a-z][a-z0-9-]*(\/[a-z][a-z0-9-]*)*$/.test(tool.action) ||
      actions.has(tool.action)
    )
      fail('invalid or duplicate action identity')
    if (!['read', 'write'].includes(tool.effect))
      fail('each tool needs an explicit read/write effect')
    if (tool.effect === 'write' && tool.allowWrite !== true)
      fail('write actions require allowWrite: true')
    if (
      !Array.isArray(tool.scopes) ||
      !tool.scopes.length ||
      tool.scopes.some((s) => typeof s !== 'string' || !s || /\s/.test(s))
    )
      fail('each tool requires explicit scopes')
    if (tool.description !== undefined && typeof tool.description !== 'string')
      fail('description must be a string')
    if (
      tool.inputSchema &&
      (tool.inputSchema.type !== 'object' ||
        tool.inputSchema.additionalProperties !== false)
    )
      fail('inputSchema must be a closed object schema')
    names.add(tool.name)
    actions.add(tool.action)
    return {
      ...structuredClone(tool),
      internalPath: `/__sails_mcp_${randomUUID()}`,
    }
  })
  if (!['route', 'middleware'].includes(options.mount))
    fail('mount must be route or middleware')
  if (
    options.createServer !== undefined &&
    typeof options.createServer !== 'function'
  )
    fail('createServer must be a function')
  if (options.createServer && entries.length)
    fail('createServer cannot be combined with an Actions2 tool allowlist')
  if (options.mount === 'middleware' && !options.createServer)
    fail('middleware mount requires a custom server factory')
  if (
    options.getRequestPolicy !== undefined &&
    typeof options.getRequestPolicy !== 'function'
  )
    fail('getRequestPolicy must be a function')
  if (options.enabled) {
    if (
      typeof options.authenticate !== 'function' ||
      (!options.createServer && typeof options.prepareRequest !== 'function')
    )
      fail('authenticate and Actions2 prepareRequest callbacks are required')
    if (!options.getRequestPolicy) validateRequestPolicy(options)
    if (
      !/^\/[a-zA-Z0-9/_-]+$/.test(options.path) ||
      options.path.startsWith('/__sails_mcp_')
    )
      fail('invalid endpoint path')
  }
  for (const key of [
    'maxRequestBytes',
    'maxResponseBytes',
    'timeoutMs',
    'maxConcurrentRequests',
  ]) {
    if (!Number.isSafeInteger(options[key]) || options[key] < 1)
      fail(`${key} must be a positive integer`)
  }
  return entries
}

module.exports.validateRequestPolicy = validateRequestPolicy
