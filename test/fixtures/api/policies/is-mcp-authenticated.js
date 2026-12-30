module.exports = async function (req, res, next) {
  const override = req._sails.config.fixture.authOverride
  if (override && (await override(req, res)) === false) return
  const token = (req.headers.authorization || '').replace('Bearer ', '')
  if (!['a', 'b', 'denied', 'scope-less', 'writer'].includes(token))
    throw new Error('secret token detail')
  req.mcp = {
    subject: token,
    scopes:
      token === 'scope-less'
        ? []
        : token === 'writer'
          ? ['records:write']
          : ['records:read'],
  }
  if (req.__sailsMcpInvocation && req._sails.config.fixture.changePrincipal) {
    req.mcp = req._sails.config.fixture.changePrincipal
  }
  req.owner = token
  req.denied = token === 'denied'
  next()
}
