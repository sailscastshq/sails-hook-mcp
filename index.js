'use strict'
const normalize = require('./lib/config')
const schemaFor = require('./lib/schema')
const dispatch = require('./lib/dispatch')
const abortable = require('./lib/abortable')
const guardServer = require('./lib/guard-server')
const policyChain = require('./lib/policies')

const { responded } = policyChain

module.exports = function mcpHook(sails) {
  const trusted = new WeakMap()
  const active = new Set()
  const running = new Set()
  let entries,
    options,
    policyNames,
    stopping = false
  const genericError = () => ({
    isError: true,
    content: [{ type: 'text', text: 'The action could not be completed.' }],
  })
  async function handle(req, res) {
    if (!options?.enabled || req.url.split('?')[0] !== options.path)
      return res.status(404).end()
    if (stopping) return res.status(503).end()
    let policy
    try {
      policy = normalize.validateRequestPolicy(
        options.getRequestPolicy
          ? options.getRequestPolicy({ sails })
          : options,
      )
    } catch {
      return res.status(503).end()
    }
    if (
      !policy.allowedHosts.includes(req.headers.host) ||
      (req.headers.origin !== undefined &&
        !policy.allowedOrigins.includes(req.headers.origin))
    )
      return options.createServer
        ? res.status(403).json({ error: 'invalid_origin' })
        : res.status(403).end()
    if (!['POST', 'GET', 'DELETE'].includes(req.method))
      return res.status(405).end()
    if (
      active.size >= options.maxConcurrentRequests ||
      running.size >= options.maxConcurrentRequests
    )
      return res.status(503).end()
    const state = { controller: new AbortController(), handler: null, res }
    active.add(state)
    let timer
    const onClose = () => state.controller.abort()
    try {
      timer = setTimeout(() => {
        state.controller.abort()
        if (!res.headersSent) res.status(504).end()
        else res.destroy()
      }, options.timeoutMs)
      res.once('close', onClose)
      // Bound both a body pre-parsed by Sails and a raw request stream.
      if (
        req.body !== undefined &&
        Buffer.byteLength(JSON.stringify(req.body)) > options.maxRequestBytes
      )
        return res.status(413).end()
      let context
      try {
        context = await policyChain.authenticate(
          sails,
          policyNames,
          req,
          res,
          state.controller.signal,
        )
        if (!context) return
      } catch {
        if (!state.controller.signal.aborted && !res.headersSent) {
          res.setHeader('WWW-Authenticate', policy.challenge || 'Bearer')
          if (options.createServer)
            res.status(401).json({ error: 'invalid_token' })
          else res.status(401).end()
        }
        return
      }
      if (state.controller.signal.aborted) return
      const {
        McpServer,
        createMcpHandler,
        fromJsonSchema,
      } = require('@modelcontextprotocol/server')
      const { toNodeHandler } = require('@modelcontextprotocol/node')
      context = {
        ...context,
        scopes: [...context.scopes],
        signal: state.controller.signal,
      }
      const granted = new Set(context.scopes)
      const visible = entries.filter((tool) =>
        tool.scopes.every((scope) => granted.has(scope)),
      )
      const ScopedServer = guardServer(
        McpServer,
        options,
        state.controller.signal,
        running,
      )
      // The custom factory is an explicit trusted application boundary. Each
      // authenticated request constructs its own server, with no action exposure.
      const factory = options.createServer
        ? async () => {
            try {
              const server = await abortable(
                () =>
                  options.createServer({
                    sails,
                    principal: context,
                    response: res,
                    McpServer: ScopedServer,
                  }),
                state.controller.signal,
              )
              if (!(server instanceof ScopedServer))
                throw new Error(
                  'Custom factory must use the supplied McpServer',
                )
              return server
            } catch {
              throw new Error('MCP server could not be constructed.')
            }
          }
        : () => {
            const server = new McpServer({
              name: 'sails-hook-mcp',
              version: require('./package.json').version,
            })
            for (const tool of visible) {
              const { schema, definition } = schemaFor(sails, tool)
              server.registerTool(
                tool.name,
                {
                  description:
                    tool.description ||
                    definition.description ||
                    definition.friendlyName ||
                    tool.action,
                  inputSchema: fromJsonSchema(schema),
                  annotations: {
                    readOnlyHint: tool.effect === 'read',
                    destructiveHint: tool.effect === 'write',
                  },
                },
                async (input) => {
                  if (state.controller.signal.aborted) return genericError()
                  try {
                    const result = await dispatch(
                      sails,
                      tool,
                      input,
                      context,
                      trusted,
                      options,
                      state.controller.signal,
                      running,
                      req.headers.authorization,
                    )
                    return {
                      content: [{ type: 'text', text: JSON.stringify(result) }],
                    }
                  } catch {
                    return genericError()
                  }
                },
              )
            }
            return server
          }
      state.handler = createMcpHandler(factory, {
        legacy: 'stateless',
        maxRequestBodySize: options.maxRequestBytes,
      })
      await toNodeHandler(state.handler, {
        maxRequestBodySize: options.maxRequestBytes,
      })(req, res, req.body)
    } catch {
      if (!res.headersSent)
        res.status(500).json({ error: 'MCP request could not be completed.' })
      else if (!res.writableEnded) res.end()
    } finally {
      clearTimeout(timer)
      res.removeListener('close', onClose)
      state.controller.abort()
      try {
        await state.handler?.close()
      } finally {
        active.delete(state)
      }
    }
  }

  return {
    // Explicit pre-parser middleware mount. The app must own the URL boundary.
    handle,
    defaults: {
      mcp: {
        enabled: false,
        path: '/mcp',
        mount: 'route',
        tools: {},
        allowedHosts: [],
        allowedOrigins: [],
        maxRequestBytes: 65536,
        maxResponseBytes: 1048576,
        timeoutMs: 15000,
        maxConcurrentRequests: 32,
      },
    },
    configure() {
      options = sails.config.mcp
      entries = normalize(options)
      if (!options.enabled) return
      // Explicit private routes use ordinary Sails action targets, preserving the
      // framework's registered action middleware (including policies).
      for (const tool of entries) {
        sails.config.routes[`POST ${tool.internalPath}`] = {
          csrf: false,
          target: [
            async function mcpInvocationOnly(req, res, next) {
              const context = trusted.get(req.__sailsMcpInvocation)
              if (!context) return res.status(404).end()
              try {
                req.mcpSignal = context.signal
                const verified = await policyChain.authenticate(
                  sails,
                  policyNames,
                  req,
                  res,
                  context.signal,
                )
                if (responded(res)) return
                if (
                  !verified ||
                  verified.subject !== context.subject ||
                  !tool.scopes.every((scope) => verified.scopes.includes(scope))
                )
                  return res.status(403).end()
                if (context.signal.aborted) return res.status(503).end()
                next()
              } catch {
                if (!responded(res)) res.status(403).end()
              }
            },
            { action: tool.action },
          ],
        }
      }
      if (
        Object.keys(sails.config.routes).some(
          (address) =>
            address === options.path ||
            address.split(/\s+/).at(-1) === options.path,
        )
      )
        throw new Error('MCP route collision')
      if (options.mount === 'route')
        sails.config.routes[options.path] = { csrf: false, target: handle }
    },
    initialize(done) {
      sails.on('lower', () => {
        stopping = true
        for (const state of active) {
          state.controller.abort()
          state.res.destroy()
          state.handler?.close().catch(() => {})
        }
      })
      if (!options.enabled) return done()
      if (!sails.hooks.policies)
        return done(new Error('MCP requires the Sails policies hook'))
      sails.after('hook:policies:loaded', () => {
        try {
          policyNames = policyChain.resolve(sails)
          done()
        } catch (error) {
          done(error)
        }
      })
    },
  }
}
