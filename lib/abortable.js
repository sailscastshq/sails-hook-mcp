'use strict'
// Release request lifecycle resources even if an application authenticator stalls.
module.exports = function abortable(work, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error('MCP request cancelled'))
    if (signal.aborted) return abort()
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve()
      .then(work)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort))
  })
}
