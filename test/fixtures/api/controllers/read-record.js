module.exports = {
  friendlyName: 'Read an owned record',
  exits: { notFound: { statusCode: 404 } },
  inputs: {
    id: {
      type: 'string',
      required: true,
      custom: (value) => ['a', 'b', 'explode', 'big', 'slow'].includes(value),
    },
  },
  fn: async function ({ id }) {
    this.req._sails.config.fixture.executions++
    if (id === 'big') return { data: 'x'.repeat(2048) }
    if (id === 'slow') {
      this.req._sails.config.fixture.signal = this.req.mcpSignal
      await new Promise((resolve) => {
        this.req._sails.config.fixture.release = resolve
      })
      return { cancelled: this.req.mcpSignal.aborted }
    }
    if (id === 'explode') throw new Error('secret database password')
    if (id !== this.req.owner) throw 'notFound'
    return { id, owner: this.req.owner, policyRan: this.req.policyRan }
  },
}
