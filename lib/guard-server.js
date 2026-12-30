'use strict'

// A custom factory retains the SDK's tool/result/resource model. Wrap its
// registered handlers so abandoned HTTP requests cannot free an execution
// slot while application work is still in flight.
module.exports = function guardServer(McpServer, options, signal, running) {
  function guard(callback) {
    return async function (...args) {
      if (signal.aborted || running.size >= options.maxConcurrentRequests)
        throw new Error('MCP operation unavailable')
      const slot = {}
      running.add(slot)
      try {
        const result = await callback.apply(this, args)
        if (signal.aborted) throw new Error('MCP operation cancelled')
        if (
          Buffer.byteLength(JSON.stringify(result)) > options.maxResponseBytes
        )
          throw new Error('MCP operation exceeds response limit')
        return result
      } catch {
        // Application domain errors should be returned as deliberate MCP
        // error results. Unexpected exceptions never carry private details.
        throw new Error('MCP operation could not be completed')
      } finally {
        running.delete(slot)
      }
    }
  }
  return class ScopedMcpServer extends McpServer {
    registerTool(name, config, callback) {
      return super.registerTool(name, config, guard(callback))
    }
    registerResource(name, uri, config, callback) {
      return super.registerResource(name, uri, config, guard(callback))
    }
    registerPrompt(name, config, callback) {
      return super.registerPrompt(name, config, guard(callback))
    }
  }
}
