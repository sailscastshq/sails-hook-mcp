'use strict'
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { Sails } = require('sails')
const { Client } = require('@modelcontextprotocol/client')
const {
  StreamableHTTPClientTransport,
} = require('@modelcontextprotocol/client')
let app, base
const stats = { executions: 0, writes: 0, policies: 0 }
const tool = {
  name: 'read_record',
  action: 'read-record',
  effect: 'read',
  scopes: ['records:read'],
}
before(async () => {
  app = new Sails()
  await new Promise((resolve, reject) =>
    app.lift(
      {
        appPath: path.join(__dirname, 'fixtures'),
        port: '0',
        host: '127.0.0.1',
        environment: 'test',
        log: { level: 'silent' },
        fixture: stats,
        hooks: {
          grunt: false,
          orm: false,
          sockets: false,
          pubsub: false,
          mcp: require('..'),
        },
        globals: false,
        policies: { '*': 'owned', 'mcp/handle': 'is-mcp-authenticated' },
        security: { csrf: true },
        routes: {
          'POST /browser-write': (req, res) => res.json({ ok: true }),
        },
        session: { secret: 'disposable-local-fixture-secret-1234' },
        mcp: {
          enabled: true,
          allowedHosts: ['127.0.0.1'],
          allowedOrigins: ['https://trusted.example'],
          tools: {
            'read-record': {
              name: 'read_record',
              effect: 'read',
              scopes: ['records:read'],
            },
            'update-record': {
              name: 'update_record',
              effect: 'write',
              allowWrite: true,
              scopes: ['records:write'],
            },
          },
        },
      },
      (error) => (error ? reject(error) : resolve()),
    ),
  )
  base = `http://127.0.0.1:${app.hooks.http.server.address().port}`
  app.config.mcp.allowedHosts.push(new URL(base).host)
})
after(async () => {
  if (app) await new Promise((resolve) => app.lower(resolve))
})
async function client(token = 'a', options = {}) {
  const c = new Client(
    { name: 'fixture', version: '1.0.0' },
    options.protocolOptions,
  )
  const { protocolOptions, ...transportOptions } = options
  const transport = new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    ...transportOptions,
  })
  await c.connect(transport)
  return c
}
async function using(token, fn, options) {
  const c = await client(token, options)
  try {
    return await fn(c)
  } finally {
    await c.close()
  }
}
function parsed(result) {
  return JSON.parse(result.content[0].text)
}
test('native policy mapping is registered without exposing a transport action or blueprint', async () => {
  assert.deepEqual(app.config.policies['mcp/handle'], ['is-mcp-authenticated'])
  assert.equal(typeof app._actionMiddleware['mcp/handle'][0], 'function')
  assert.equal(app._actions['mcp/handle'], undefined)
  assert.equal((await fetch(base + '/mcp/handle')).status, 404)
})
test('ordinary browser write still requires CSRF', async () => {
  assert.equal(app.config.security.csrf, true)
  const res = await fetch(base + '/browser-write', { method: 'POST' })
  assert.equal(res.status, 403)
})
test('official client negotiates MCP and discovers only the selected action', async () => {
  await using('a', async (c) => {
    const result = await c.listTools()
    assert.deepEqual(
      result.tools.map((t) => t.name),
      ['read_record'],
    )
    assert.equal(result.tools[0].inputSchema.additionalProperties, false)
  })
})
test('Actions2 dispatch runs real policies and tenant context', async () => {
  await using('a', async (c) => {
    const result = await c.callTool({
      name: 'read_record',
      arguments: { id: 'a' },
    })
    assert.deepEqual(parsed(result), { id: 'a', owner: 'a', policyRan: true })
  })
})
test('cross-tenant reads and policy denials return redacted failures', async () => {
  await using('a', async (c) =>
    assert.equal(
      (await c.callTool({ name: 'read_record', arguments: { id: 'b' } }))
        .isError,
      true,
    ),
  )
  const beforeDenial = {
    executions: app.config.fixture.executions,
    policies: app.config.fixture.policies,
  }
  await using('denied', async (c) => {
    const result = await c.callTool({
      name: 'read_record',
      arguments: { id: 'a' },
    })
    assert.equal(result.isError, true)
    assert.doesNotMatch(JSON.stringify(result), /private policy reason/)
  })
  assert.equal(app.config.fixture.policies, beforeDenial.policies + 1)
  assert.equal(app.config.fixture.executions, beforeDenial.executions)
})
test('invalid Actions2 input and unknown arguments never execute the action', async () => {
  const initial = app.config.fixture.executions
  const initialPolicies = app.config.fixture.policies
  await using('a', async (c) => {
    for (const args of [
      {},
      { id: 42 },
      { id: 'invalid' },
      { id: 'a', owner: 'b' },
    ]) {
      const result = await c.callTool({ name: 'read_record', arguments: args })
      assert.equal(result.isError, true)
    }
  })
  assert.equal(app.config.fixture.executions, initial)
  // The custom-validator failure reaches Sails; schema-invalid inputs do not.
  assert.equal(app.config.fixture.policies, initialPolicies + 1)
})
test('missing scopes hide tools and exact hidden action calls fail', async () => {
  await using('scope-less', async (c) => {
    assert.deepEqual((await c.listTools()).tools, [])
    await assert.rejects(
      c.callTool({ name: 'read_record', arguments: { id: 'a' } }),
    )
  })
  await using('a', async (c) => {
    await assert.rejects(
      c.callTool({ name: 'update-record', arguments: { id: 'a' } }),
    )
  })
  assert.equal(app.config.fixture.writes, 0)
})
test('concurrent users retain distinct tenant contexts', async () => {
  const values = await Promise.all(
    ['a', 'b'].map((id) =>
      using(id, async (c) =>
        parsed(await c.callTool({ name: 'read_record', arguments: { id } })),
      ),
    ),
  )
  assert.deepEqual(
    values.map((v) => v.owner),
    ['a', 'b'],
  )
})
test('unexpected action exceptions do not expose secrets', async () => {
  await using('a', async (c) => {
    const result = await c.callTool({
      name: 'read_record',
      arguments: { id: 'explode' },
    })
    assert.equal(result.isError, true)
    assert.doesNotMatch(JSON.stringify(result), /password|database/)
  })
})
test('HTTP authentication and origin/host checks fail closed', async () => {
  assert.equal(
    (await fetch(base + '/mcp', { method: 'POST', body: '{}' })).status,
    401,
  )
  assert.equal(
    (
      await fetch(base + '/mcp', {
        method: 'POST',
        headers: { authorization: 'Bearer expired' },
        body: '{}',
      })
    ).status,
    401,
  )
  assert.equal(
    (
      await fetch(base + '/mcp', {
        method: 'POST',
        headers: { origin: 'https://evil.example', authorization: 'Bearer a' },
        body: '{}',
      })
    ).status,
    403,
  )
  assert.equal(
    await new Promise((resolve) => {
      const req = require('node:http').request(
        base + '/mcp',
        {
          method: 'POST',
          headers: { host: 'evil.example', authorization: 'Bearer a' },
        },
        (res) => {
          res.resume()
          resolve(res.statusCode)
        },
      )
      req.end('{}')
    }),
    403,
  )
})
test('private action routes reject direct HTTP calls', async () => {
  const internal = Object.keys(app.config.routes)
    .find((key) => key.startsWith('POST /__sails_mcp_'))
    .slice(5)
  assert.equal(
    (
      await fetch(base + internal, {
        method: 'POST',
        headers: {
          authorization: 'Bearer a',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ id: 'a', owner: 'a' }),
      })
    ).status,
    404,
  )
})
test('parsed body byte limit is enforced before authentication/dispatch', async () => {
  assert.equal(
    (
      await fetch(base + '/mcp', {
        method: 'POST',
        headers: {
          authorization: 'Bearer a',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ payload: 'x'.repeat(66000) }),
      })
    ).status,
    413,
  )
})
test('explicitly opted-in write still requires its own granted scope', async () => {
  await using('a', (c) =>
    assert.rejects(
      c.callTool({ name: 'update_record', arguments: { id: 'a' } }),
    ),
  )
  const initial = app.config.fixture.writes
  await using('writer', async (c) => {
    assert.deepEqual(
      (await c.listTools()).tools.map((t) => t.name),
      ['update_record'],
    )
    assert.equal(
      (await c.callTool({ name: 'update_record', arguments: { id: 'a' } }))
        .isError,
      undefined,
    )
  })
  assert.equal(app.config.fixture.writes, initial + 1)
})
for (const version of ['2026-07-28', '2025-11-25']) {
  test(`official client pinned to ${version} can invoke a Sails action`, async () => {
    await using(
      'a',
      async (c) => {
        assert.deepEqual(
          parsed(
            await c.callTool({ name: 'read_record', arguments: { id: 'a' } }),
          ),
          { id: 'a', owner: 'a', policyRan: true },
        )
      },
      {
        protocolOptions:
          version === '2026-07-28'
            ? { versionNegotiation: { mode: { pin: version } } }
            : { supportedProtocolVersions: [version] },
      },
    )
  })
}
test('oversized action output is a redacted failure', async () => {
  const before = app.config.mcp.maxResponseBytes
  app.config.mcp.maxResponseBytes = 256
  try {
    await using('a', async (c) =>
      assert.equal(
        (await c.callTool({ name: 'read_record', arguments: { id: 'big' } }))
          .isError,
        true,
      ),
    )
  } finally {
    app.config.mcp.maxResponseBytes = before
  }
})
test('action concurrency is bounded and timeout aborts its signal', async () => {
  const c = await client('a')
  const before = {
    max: app.config.mcp.maxConcurrentRequests,
    timeout: app.config.mcp.timeoutMs,
  }
  app.config.mcp.maxConcurrentRequests = 1
  app.config.mcp.timeoutMs = 100
  try {
    const pending = c
      .callTool({ name: 'read_record', arguments: { id: 'slow' } })
      .catch((error) => error)
    while (!app.config.fixture.release)
      await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(
      (
        await fetch(base + '/mcp', {
          method: 'POST',
          headers: { authorization: 'Bearer a' },
          body: '{}',
        })
      ).status,
      503,
    )
    await pending
    // An action which ignores cancellation retains its slot until it finishes.
    assert.equal(
      (
        await fetch(base + '/mcp', {
          method: 'POST',
          headers: { authorization: 'Bearer a' },
          body: '{}',
        })
      ).status,
      503,
    )
    app.config.fixture.release()
    await new Promise((resolve) => setImmediate(resolve))
  } finally {
    app.config.fixture.release?.()
    delete app.config.fixture.release
    app.config.mcp.maxConcurrentRequests = before.max
    app.config.mcp.timeoutMs = before.timeout
    await c.close()
  }
})
test('stalled authentication times out and releases HTTP capacity', async () => {
  const timeout = app.config.mcp.timeoutMs
  const max = app.config.mcp.maxConcurrentRequests
  app.config.mcp.timeoutMs = 50
  app.config.mcp.maxConcurrentRequests = 1
  let observedSignal
  app.config.fixture.authOverride = async (req) => {
    observedSignal = req.mcpSignal
    return new Promise(() => {})
  }
  try {
    assert.equal(
      (
        await fetch(base + '/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
      ).status,
      504,
    )
    assert.equal(observedSignal.aborted, true)
  } finally {
    delete app.config.fixture.authOverride
    app.config.mcp.timeoutMs = timeout
    app.config.mcp.maxConcurrentRequests = max
  }
  await using('a', async (c) =>
    assert.equal((await c.listTools()).tools.length, 1),
  )
})
test('malformed protocol requests do not execute actions', async () => {
  const executions = app.config.fixture.executions
  const response = await fetch(base + '/mcp', {
    method: 'POST',
    headers: {
      authorization: 'Bearer a',
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      method: 'tools/call',
      params: { name: 'read_record', arguments: { id: 'a' } },
    }),
  })
  assert.equal(response.status, 400)
  assert.equal(app.config.fixture.executions, executions)
})
test('client disconnect aborts the action signal', async () => {
  delete app.config.fixture.release
  const http = require('node:http')
  const req = http.request(base + '/mcp', {
    method: 'POST',
    headers: {
      authorization: 'Bearer a',
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
  })
  req.on('error', () => {})
  req.end(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'read_record', arguments: { id: 'slow' } },
    }),
  )
  try {
    while (!app.config.fixture.release)
      await new Promise((resolve) => setTimeout(resolve, 5))
    req.destroy()
    await new Promise((resolve) => setTimeout(resolve, 15))
    assert.equal(app.config.fixture.signal.aborted, true)
  } finally {
    req.destroy()
    app.config.fixture.release?.()
    delete app.config.fixture.release
    await new Promise((resolve) => setImmediate(resolve))
  }
})
test('named authentication policy rejection fails closed before action policies or execution', async () => {
  const executions = app.config.fixture.executions
  app.config.fixture.authOverride = (req) => {
    if (!req.__sailsMcpInvocation) return
    throw new Error('private adapter error')
  }
  try {
    await using('a', async (c) => {
      const result = await c.callTool({
        name: 'read_record',
        arguments: { id: 'a' },
      })
      assert.equal(result.isError, true)
      assert.doesNotMatch(JSON.stringify(result), /private adapter/)
    })
    assert.equal(app.config.fixture.executions, executions)
  } finally {
    delete app.config.fixture.authOverride
  }
})
test('named authentication policy denial response stops all action execution', async () => {
  const executions = app.config.fixture.executions
  const policies = app.config.fixture.policies
  app.config.fixture.authOverride = (req, res) => {
    if (!req.__sailsMcpInvocation) return
    req.owner = 'a'
    res.status(403).json({ detail: 'private adapter denial' })
    return false
  }
  try {
    await using('a', async (c) => {
      assert.equal(
        (await c.callTool({ name: 'read_record', arguments: { id: 'a' } }))
          .isError,
        true,
      )
    })
    assert.equal(app.config.fixture.executions, executions)
    assert.equal(app.config.fixture.policies, policies)
  } finally {
    delete app.config.fixture.authOverride
  }
})
test('fresh invocation rechecks identity and scope before existing action policies', async () => {
  const executions = app.config.fixture.executions
  for (const principal of [
    { subject: 'b', scopes: ['records:read'] },
    { subject: 'a', scopes: [] },
  ]) {
    app.config.fixture.changePrincipal = principal
    try {
      await using('a', async (c) =>
        assert.equal(
          (await c.callTool({ name: 'read_record', arguments: { id: 'a' } }))
            .isError,
          true,
        ),
      )
    } finally {
      delete app.config.fixture.changePrincipal
    }
  }
  assert.equal(app.config.fixture.executions, executions)
})
test('failed authentication never creates a callable or discoverable tool surface', async () => {
  const executions = app.config.fixture.executions
  const policies = app.config.fixture.policies
  for (const token of ['', 'expired']) {
    for (const method of ['tools/list', 'tools/call']) {
      const response = await fetch(base + '/mcp', {
        method: 'POST',
        headers: {
          authorization: token ? `Bearer ${token}` : '',
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method,
          ...(method === 'tools/call' && {
            params: { name: 'read_record', arguments: { id: 'a' } },
          }),
        }),
      })
      assert.equal(response.status, 401)
      assert.equal(await response.text(), '')
    }
  }
  assert.equal(app.config.fixture.executions, executions)
  assert.equal(app.config.fixture.policies, policies)
})
test('Sails action reload and route flush retain exact endpoint and authorization', async () => {
  const oldAction = app._actions['read-record']
  await new Promise((resolve, reject) =>
    app.reloadActions((error) => (error ? reject(error) : resolve())),
  )
  assert.notEqual(app._actions['read-record'], oldAction)
  for (let phase = 0; phase < 2; phase++) {
    if (phase) app.router.flush()
    await using('a', async (client) => {
      assert.deepEqual(
        parsed(
          await client.callTool({
            name: 'read_record',
            arguments: { id: 'a' },
          }),
        ),
        { id: 'a', owner: 'a', policyRan: true },
      )
      assert.equal(
        (await client.callTool({ name: 'read_record', arguments: { id: 'b' } }))
          .isError,
        true,
      )
    })
    assert.equal((await fetch(base + '/mcp/handle')).status, 404)
    const internal = Object.keys(app.config.routes)
      .find((key) => key.startsWith('POST /__sails_mcp_'))
      .split(' ')[1]
    assert.equal(
      (
        await fetch(base + internal, {
          method: 'POST',
          headers: { Authorization: 'Bearer a' },
        })
      ).status,
      404,
    )
    assert.equal(
      (await fetch(base + '/browser-write', { method: 'POST' })).status,
      403,
    )
  }
})
test('Sails shutdown aborts and closes in-flight exchanges', async () => {
  const c = await client('a')
  delete app.config.fixture.release
  const pending = c
    .callTool({ name: 'read_record', arguments: { id: 'slow' } })
    .catch((error) => error)
  while (!app.config.fixture.release)
    await new Promise((resolve) => setTimeout(resolve, 5))
  const current = app
  const release = current.config.fixture.release
  try {
    await new Promise((resolve) => current.lower(resolve))
    app = null
    assert.equal(current.config.fixture.signal.aborted, true)
    assert.ok(await pending)
  } finally {
    release()
    await c.close()
  }
})
