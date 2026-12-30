'use strict'
const { Writable } = require('node:stream')
module.exports = function dispatch(
  sails,
  tool,
  input,
  context,
  trusted,
  options,
  signal,
  running,
  authorization,
) {
  return new Promise((resolve, reject) => {
    if (running.size >= options.maxConcurrentRequests)
      return reject(new Error('MCP action capacity reached'))
    const slot = {}
    running.add(slot)
    let size = 0
    const chunks = []
    let settled = false
    const ticket = () => {}
    const request = {
      __sailsMcpInvocation: ticket,
      method: 'POST',
      url: tool.internalPath,
      originalUrl: tool.internalPath,
      body: structuredClone(input),
      query: {},
      headers: {
        accept: 'application/json',
        nosession: true,
        ...(typeof authorization === 'string' &&
        /^Bearer\s+\S+$/i.test(authorization)
          ? { authorization }
          : {}),
      },
      get(name) {
        return this.headers[name.toLowerCase()]
      },
    }
    // Identity is held out of band, never taken from tool input or HTTP headers.
    trusted.set(ticket, context)
    const response = new Writable({
      write(chunk, encoding, next) {
        size += Buffer.byteLength(chunk)
        if (size > options.maxResponseBytes) {
          finish(new Error('MCP response exceeds limit'))
        } else {
          chunks.push(Buffer.from(chunk))
        }
        next()
      },
    })
    function finish(error, value) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      trusted.delete(ticket)
      if (error) reject(error)
      else resolve(value)
    }
    let firstStatus
    Object.defineProperty(response, 'statusCode', {
      get: () => firstStatus,
      set: (value) => {
        if (firstStatus === undefined) firstStatus = value
      },
    })
    const abort = () => finish(new Error('MCP invocation cancelled'))
    const timer = setTimeout(
      () => finish(new Error('MCP action timed out')),
      options.timeoutMs,
    )
    signal?.addEventListener('abort', abort, { once: true })
    response.on('error', (error) => {
      running.delete(slot)
      finish(error)
    })
    response.on('finish', () => {
      running.delete(slot)
      if (response.statusCode < 200 || response.statusCode >= 300)
        return finish(new Error('Sails action rejected request'))
      try {
        const text = Buffer.concat(chunks).toString('utf8')
        const value = text ? JSON.parse(text) : null
        finish(null, value)
      } catch {
        finish(new Error('MCP actions must return JSON'))
      }
    })
    if (signal?.aborted) {
      running.delete(slot)
      return abort()
    }
    try {
      sails.router.route(request, { _clientRes: response })
    } catch (error) {
      running.delete(slot)
      finish(error)
    }
  })
}
