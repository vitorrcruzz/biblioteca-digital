const path = require('node:path');
const fs = require('node:fs');

// Durable intent lets cleanup resume even after Firebase deletion or a restart.
function createAccountDeletion({ auth, usersDb, closeUserDb, dataDir, remove = fs.unlinkSync }) {
  const running = new Set();
  async function finish(uid) {
    if (running.has(uid)) return false;
    running.add(uid);
    try {
      try { await auth.deleteUser(uid); }
      catch (error) { if (error.code !== 'auth/user-not-found') throw error; }
      closeUserDb(uid);
      const target = path.resolve(dataDir, `books_${uid}.db`);
      if (path.dirname(target) !== path.resolve(dataDir)) throw new Error('Invalid account path');
      for (const suffix of ['', '-wal', '-shm']) {
        try { remove(target + suffix); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      usersDb.transaction(() => {
        usersDb.prepare('DELETE FROM users WHERE uid = ?').run(uid);
        usersDb.prepare('DELETE FROM account_deletions WHERE uid = ?').run(uid);
      })();
      return true;
    } finally { running.delete(uid); }
  }
  async function request(uid) {
    usersDb.prepare('INSERT OR IGNORE INTO account_deletions (uid) VALUES (?)').run(uid);
    try { return await finish(uid); }
    catch { return false; } // Persisted and retried; access is already blocked.
  }
  async function retryPending() {
    for (const { uid } of usersDb.prepare('SELECT uid FROM account_deletions').all()) {
      try { await finish(uid); }
      catch { console.error('Exclusão de conta pendente; nova tentativa em 60 segundos.'); }
    }
  }
  return { request, retryPending };
}
module.exports = { createAccountDeletion };
