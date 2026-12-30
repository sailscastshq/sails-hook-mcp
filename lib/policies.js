'use strict'
const abortable = require('./abortable')
const identity = 'mcp/handle'
function resolve(sails) {
  const names = sails.config.policies[identity]
  const list = Array.isArray(names) ? names : [names]
  if (!list.length || list.some((name) => typeof name !== 'string' || !name))
    throw new Error(
      'MCP requires an explicit named config/policies.js mcp/handle policy chain',
    )
  const policies = sails.hooks.policies?.middleware
  if (
    list.some(
      (name) =>
        !Object.hasOwn(policies || {}, name.toLowerCase()) ||
        typeof policies?.[name.toLowerCase()] !== 'function',
    )
  )
    throw new Error(
      'MCP config/policies.js mcp/handle references an unknown policy',
    )
  return list.map((name) => name.toLowerCase())
}
function responded(res) {
  return Boolean(
    res.headersSent ||
      res.writableEnded ||
      res.finished ||
      res._virtualResponseStarted ||
      (res._clientRes && res._clientRes.statusCode !== undefined),
  )
}
async function authenticate(sails, names, req, res, signal) {
  delete req.mcp
  req._sails = sails
  req.options = { ...req.options, action: identity }
  req.mcpSignal = signal
  for (const name of names) {
    if (signal.aborted || responded(res)) return
    await abortable(
      () =>
        new Promise((resolve, reject) => {
          let done = false
          function finish(error) {
            if (done) return
            done = true
            res.removeListener('finish', onEnd)
            res.removeListener('close', onEnd)
            signal.removeEventListener('abort', onAbort)
            if (error) reject(error)
            else resolve()
          }
          const onEnd = () => finish()
          const onAbort = () => finish(new Error('MCP request cancelled'))
          res.once('finish', onEnd)
          res.once('close', onEnd)
          signal.addEventListener('abort', onAbort, { once: true })
          try {
            const policy = sails.hooks.policies.middleware[name]
            if (typeof policy !== 'function')
              throw new Error('MCP policy unavailable')
            Promise.resolve(policy(req, res, finish)).then(() => {
              if (responded(res)) finish()
            }, finish)
          } catch (error) {
            finish(error)
          }
        }),
      signal,
    )
    if (responded(res)) return
  }
  const principal = req.mcp
  if (
    !principal ||
    typeof principal.subject !== 'string' ||
    !principal.subject ||
    !Array.isArray(principal.scopes) ||
    principal.scopes.some((s) => typeof s !== 'string' || !s)
  )
    throw new Error('Invalid MCP principal')
  return { ...principal, scopes: [...principal.scopes], signal }
}
module.exports = { resolve, authenticate, responded }
