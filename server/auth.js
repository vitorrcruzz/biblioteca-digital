const path = require("path");
const { initializeApp, getApps, cert } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");

// Inicializa o Firebase Admin apenas uma vez
// (firebase-admin v14+ usa a API modular — sem o antigo namespace admin.*)
if (!getApps().length) {
  initializeApp({
    credential: cert(path.join(__dirname, "firebase-admin-key.json")),
  });
}

const auth = getAuth();
const rejectedTokens = new Set([
  "auth/argument-error",
  "auth/invalid-id-token",
  "auth/id-token-expired",
  "auth/id-token-revoked",
  "auth/user-disabled",
  "auth/user-not-found",
]);

async function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Token não fornecido" });
  }

  const token = authHeader.split("Bearer ")[1];

  try {
    const decoded = await auth.verifyIdToken(token, true);
    const { usersDb } = require('./database');
    if (usersDb.prepare('SELECT 1 FROM account_deletions WHERE uid = ?').get(decoded.uid)) {
      return res.status(401).json({ error: 'Esta conta está sendo excluída.' });
    }
    req.user = {
      uid: decoded.uid,
      email: decoded.email,
      name: decoded.name || decoded.email,
      auth_time: decoded.auth_time,
    };
  } catch (err) {
    if (rejectedTokens.has(err.code)) {
      return res.status(401).json({ error: "Sessão inválida ou expirada. Entre novamente." });
    }
    const code = typeof err.code === "string" && /^(?:auth\/)?[\w-]+$/.test(err.code)
      ? err.code : "desconhecido";
    console.error("[auth] Falha ao validar sessão:", code);
    return res.status(503).json({ error: "Não foi possível validar a sessão agora. Tente novamente." });
  }
  next();
}

module.exports = { authMiddleware, auth };
