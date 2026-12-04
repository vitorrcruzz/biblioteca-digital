// Refreshing a token is not reauthentication: use auth_time, never iat.
function requireRecentAuth(req, res, next) {
  const authenticatedAt = req.user?.auth_time;
  const age = Date.now() / 1000 - authenticatedAt;
  if (!Number.isFinite(authenticatedAt) || age < -60 || age > 300) {
    return res.status(403).json({
      code: 'REAUTH_REQUIRED',
      error: 'Confirme sua identidade novamente para continuar.',
    });
  }
  next();
}
module.exports = { requireRecentAuth };
