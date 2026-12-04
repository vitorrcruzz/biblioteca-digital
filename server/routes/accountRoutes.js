const express = require("express");
const router = express.Router();
const path = require("path");
const { getUserDb, closeUserDb, usersDb } = require("../database");
const { auth } = require("../auth");
const { requireRecentAuth } = require('../recent-auth');
const deletions = require('../account-deletion').createAccountDeletion({
  auth, usersDb, closeUserDb, dataDir: path.join(__dirname, '../data'),
});
const retryDeletions = () => deletions.retryPending().catch(() => {
  console.error('Não foi possível consultar as exclusões pendentes.');
});
retryDeletions();
setInterval(retryDeletions, 60000).unref();

// GET /api/account — retorna dados do usuário
router.get("/", async (req, res) => {
  // Firebase is authoritative after a verified email change, including links
  // opened on a different device. Never trust an email supplied by the client.
  const profile = await auth.getUser(req.user.uid);
  usersDb.prepare("UPDATE users SET email = ? WHERE uid = ?")
    .run(profile.email || '', req.user.uid);
  const user = usersDb.prepare("SELECT * FROM users WHERE uid = ?").get(req.user.uid);
  if (!user) return res.status(404).json({ error: "Usuário não encontrado" });
  res.json(user);
});

// PUT /api/account/name — atualiza nome
router.put("/name", async (req, res) => {
  const { name } = req.body;
  if (!name || name.trim() === "") return res.status(400).json({ error: "Nome é obrigatório" });

  try {
    await auth.updateUser(req.user.uid, { displayName: name.trim() });
    usersDb.prepare("UPDATE users SET name = ? WHERE uid = ?").run(name.trim(), req.user.uid);
    res.json({ success: true });
  } catch (err) {
    console.error("Erro ao atualizar nome:", err);
    res.status(500).json({ error: "Erro ao atualizar nome." });
  }
});
// Legacy clients must reload: direct Admin SDK email changes bypass verification.
router.put("/email", (req, res) => {
  res.status(410).json({ error: "Recarregue a página e confirme o novo e-mail pelo link de verificação." });
});

// PUT /api/account/goal — adiciona ou atualiza meta do ano atual
router.put("/goal", (req, res) => {
  const { year, target } = req.body;
  if (!year || !target) return res.status(400).json({ error: "Ano e meta são obrigatórios" });

  const db = getUserDb(req.user.uid);
  db.prepare(`
    INSERT INTO goals (year, target) VALUES (?, ?)
    ON CONFLICT(year) DO UPDATE SET target = excluded.target
  `).run(Number(year), Number(target));
  res.json({ year: Number(year), target: Number(target) });
});

// DELETE /api/account/books — apaga todos os livros do usuário
router.delete("/books", requireRecentAuth, (req, res) => {
  const db = getUserDb(req.user.uid);
  db.transaction(() => {
    db.prepare("DELETE FROM books").run();
    db.prepare("DELETE FROM goals").run();
  })();
  res.json({ success: true });
});

// DELETE /api/account — desativa/exclui conta
router.delete("/", requireRecentAuth, async (req, res) => {
  const uid = req.user.uid;
  try {
    const complete = await deletions.request(uid);
    res.status(complete ? 200 : 202).json({ success: true, pending: !complete });
  } catch (err) {
    console.error("Erro ao excluir conta:", err);
    res.status(500).json({ error: "Erro ao excluir conta" });
  }
});
module.exports = router;
