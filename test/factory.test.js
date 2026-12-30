'use strict'
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { Sails } = require('sails')
const {
  Client,
  StreamableHTTPClientTransport,
} = require('@modelcontextprotocol/client')
const path = require('node:path')
let app,
  base,
  factoryCalls = 0,
  revoked = false
const seenServers = new Set()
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
        hooks: {
          grunt: false,
          orm: false,
          sockets: false,
          pubsub: false,
          mcp: require('..'),
        },
        globals: false,
        policies: {
          'mcp/handle': 'factory-authenticate',
          moduleDefinitions: {
            async 'factory-authenticate'(req, res, next) {
              const token = (req.headers.authorization || '').replace(
                'Bearer ',
                '',
              )
              if (
                !['a', 'b', 'scope-less'].includes(token) ||
                (token === 'b' && revoked)
              )
                throw new Error('private token error')
              req.mcp = {
                subject: token,
                scopes: token === 'scope-less' ? [] : ['read'],
              }
              next()
            },
          },
        },
        security: { csrf: true },
        session: { secret: 'disposable-local-factory-fixture-secret-1234' },
        routes: {
          'POST /browser-write': (req, res) => res.json({ ok: true }),
        },
        http: {
          middleware: {
            order: [
              'cookieParser',
              'session',
              'fixtureMcp',
              'bodyParser',
              'router',
            ],
            fixtureMcp(req, res, next) {
              if (req.url.split('?')[0] === '/mcp')
                return app.hooks.mcp.handle(req, res)
              next()
            },
          },
        },
        mcp: {
          enabled: true,
          mount: 'middleware',
          maxRequestBytes: 4000,
          maxResponseBytes: 4000,
          getRequestPolicy: () => ({
            allowedHosts: [new URL(base).host],
            allowedOrigins: ['https://trusted.example'],
            challenge:
              'Bearer resource_metadata="https://trusted.example/metadata"',
          }),
          async createServer({ principal, McpServer }) {
            factoryCalls++
            const server = new McpServer({ name: 'fixture-rich', version: '1' })
            seenServers.add(server)
            if (principal.scopes.includes('read')) {
              server.registerTool(
                'rich_read',
                { description: 'Read own data' },
                async () => ({
                  content: [{ type: 'text', text: principal.subject }],
                  structuredContent: { owner: principal.subject },
                }),
              )
              server.registerResource(
                'widget',
                'ui://fixture/widget',
                {
                  mimeType: 'text/html;profile=mcp-app',
                },
                async () => ({
                  contents: [
                    {
                      uri: 'ui://fixture/widget',
                      text: 'Widget ' + principal.subject,
                      mimeType: 'text/html;profile=mcp-app',
                    },
                  ],
                }),
              )
              server.registerTool(
                'large',
                { description: 'Oversized' },
                async () => ({
                  content: [{ type: 'text', text: 'x'.repeat(8000) }],
                }),
              )
              server.registerTool(
                'private_error',
                { description: 'Raises error' },
                async () => {
                  throw new Error('private error detail')
                },
              )
            }
            return server
          },
        },
      },
      (err) => (err ? reject(err) : resolve()),
    ),
  )
  base = 'http://127.0.0.1:' + app.hooks.http.server.address().port
})
after(async () => {
  if (app) await new Promise((resolve) => app.lower(resolve))
})
async function using(token, run) {
  const client = new Client({ name: 'fixture', version: '1' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
      requestInit: { headers: { authorization: 'Bearer ' + token } },
    }),
  )
  try {
    return await run(client)
  } finally {
    await client.close()
  }
}
test('ordinary browser write still requires CSRF', async () => {
  assert.equal(app.config.security.csrf, true)
  const res = await fetch(base + '/browser-write', { method: 'POST' })
  assert.equal(res.status, 403)
})
test('factory middleware requires a verified principal and exact origin', async () => {
  const before = factoryCalls
  const absent = await fetch(base + '/mcp')
  assert.equal(absent.status, 401)
  assert.match(absent.headers.get('www-authenticate'), /resource_metadata/)
  assert.equal(
    (
      await fetch(base + '/mcp', {
        headers: { origin: 'https://evil.example', authorization: 'Bearer a' },
      })
    ).status,
    403,
  )
  assert.equal(factoryCalls, before)
})
test('factory preserves rich results, resources and request-scoped tenants', async () => {
  await Promise.all(
    ['a', 'b'].map((token) =>
      using(token, async (client) => {
        assert.deepEqual(
          (await client.listTools()).tools.map((tool) => tool.name).sort(),
          ['large', 'private_error', 'rich_read'],
        )
        assert.deepEqual(
          (await client.callTool({ name: 'rich_read', arguments: {} }))
            .structuredContent,
          { owner: token },
        )
        const resources = await client.listResources()
        assert.equal(resources.resources[0].uri, 'ui://fixture/widget')
        const resource = await client.readResource({
          uri: 'ui://fixture/widget',
        })
        assert.equal(resource.contents[0].text, 'Widget ' + token)
      }),
    ),
  )
  assert.equal(factoryCalls, seenServers.size)
})
test('factory app chooses scope visibility, rejects revocation on every HTTP call', async () => {
  await using('scope-less', async (client) => {
    assert.equal((await client.listTools()).tools.length, 0)
    // SDK reports unknown tool as an error or rejected RPC, never a result.
    try {
      assert.equal(
        (await client.callTool({ name: 'rich_read', arguments: {} })).isError,
        true,
      )
    } catch (err) {
      assert.match(err.message, /tool|capability|Method not found/i)
    }
  })
  revoked = true
  try {
    assert.equal(
      (
        await fetch(base + '/mcp', {
          headers: { authorization: 'Bearer b' },
        })
      ).status,
      401,
    )
  } finally {
    revoked = false
  }
})
test('factory raw-body and output bounds and redaction', async () => {
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/list',
    params: { blob: 'x'.repeat(5000) },
  })
  const before = factoryCalls
  const response = await fetch(base + '/mcp', {
    method: 'POST',
    headers: {
      authorization: 'Bearer a',
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body,
  })
  assert.equal(response.status, 413)
  assert.equal(factoryCalls, before)
  await using('a', async (client) => {
    for (const name of ['large', 'private_error']) {
      const result = await client.callTool({ name, arguments: {} })
      assert.equal(result.isError, true)
      assert.doesNotMatch(JSON.stringify(result), /private error detail|x{100}/)
    }
  })
})
