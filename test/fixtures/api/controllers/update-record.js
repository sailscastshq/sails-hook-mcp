module.exports = {
  inputs: { id: { type: 'string', required: true } },
  fn: async function ({ id }) {
    this.req._sails.config.fixture.writes++
    return { id }
  },
}
