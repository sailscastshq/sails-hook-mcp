module.exports = function (req, res, next) {
  req._sails.config.fixture.policies++
  if (!req.owner || req.denied)
    return res.status(403).json({ detail: 'private policy reason' })
  req.policyRan = true
  next()
}
