const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { config } = require('./config');
const templates = require('./templates');

const DB_FILE = path.resolve(config.dbPath);
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
const db = new DatabaseSync(DB_FILE);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS contests (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    name             TEXT    NOT NULL,
    status           TEXT    NOT NULL DEFAULT 'active', -- active | finished | applying | published
    initial_points   INTEGER NOT NULL,
    min_points       INTEGER NOT NULL,
    created_by       TEXT    NOT NULL,
    created_by_name  TEXT    NOT NULL,
    created_at       INTEGER NOT NULL,
    finished_at      INTEGER,
    published_at     INTEGER,
    published_by     TEXT,
    current_stage_id INTEGER,
    apply_result     TEXT
  );

  CREATE TABLE IF NOT EXISTS stages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    contest_id INTEGER NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
    name       TEXT    NOT NULL,
    key        TEXT    NOT NULL DEFAULT 'geral',
    time_label TEXT    NOT NULL DEFAULT '',
    sort       INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS groups (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    contest_id INTEGER NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
    name       TEXT    NOT NULL
  );

  CREATE TABLE IF NOT EXISTS participants (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    contest_id        INTEGER NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
    user_id           TEXT    NOT NULL,
    display_name      TEXT    NOT NULL,
    username          TEXT,
    avatar            TEXT,
    points            INTEGER NOT NULL,
    decision          TEXT    NOT NULL DEFAULT 'pending', -- pending | approved | rejected
    present           INTEGER,                            -- NULL = não chamado, 1 = presente, 0 = faltou
    term_signed       INTEGER NOT NULL DEFAULT 0,
    group_id          INTEGER REFERENCES groups(id) ON DELETE SET NULL,
    eliminated_at     INTEGER,
    eliminated_reason TEXT,
    eliminated_by     TEXT,
    result_note       TEXT,
    UNIQUE (contest_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS events (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    contest_id      INTEGER NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
    participant_id  INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    stage_id        INTEGER REFERENCES stages(id) ON DELETE SET NULL,
    instructor_id   TEXT    NOT NULL,
    instructor_name TEXT    NOT NULL,
    delta           INTEGER NOT NULL,
    reason          TEXT    NOT NULL,
    group_name      TEXT,
    created_at      INTEGER NOT NULL,
    undone_by_name  TEXT
  );

  CREATE TABLE IF NOT EXISTS notes (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    contest_id     INTEGER NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
    participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    author_id      TEXT    NOT NULL,
    author_name    TEXT    NOT NULL,
    text           TEXT    NOT NULL,
    created_at     INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS reasons (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    stage_key TEXT    NOT NULL DEFAULT 'geral',
    label     TEXT    NOT NULL,
    delta     INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS acao_overrides (
    report_id  TEXT PRIMARY KEY,
    result     TEXT,             -- won | lost | NULL (automático)
    ignored    INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT,
    updated_at INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_events_contest ON events(contest_id);
  CREATE INDEX IF NOT EXISTS idx_participants_user ON participants(user_id);
`);

// migração: ranking ao vivo
{
  const cols = db.prepare('PRAGMA table_info(contests)').all().map((c) => c.name);
  if (!cols.includes('ranking_channel_id')) db.exec('ALTER TABLE contests ADD COLUMN ranking_channel_id TEXT');
  if (!cols.includes('ranking_message_id')) db.exec('ALTER TABLE contests ADD COLUMN ranking_message_id TEXT');
}

if (db.prepare('SELECT COUNT(*) AS n FROM reasons').get().n === 0) {
  const ins = db.prepare('INSERT INTO reasons (stage_key, delta, label) VALUES (?, ?, ?)');
  for (const [key, delta, label] of templates.reasons) ins.run(key, delta, label);
}

class UserError extends Error {}

function tx(fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

const ID_RE = /^\d{17,20}$/;
const STATUS_NAMES = {
  active: 'em andamento', finished: 'encerrado', applying: 'sendo aplicado no Discord', published: 'finalizado',
};

// ===================== CONFIGURAÇÕES =====================
const DEFAULT_SETTINGS = {
  adminRoleIds: [],            // Comando / Subcomando — acesso total
  instructorRoleIds: [],       // Instrutores — só pontuam
  metasRoleIds: [],            // Podem VER o 📊 Metas CORE (o Comando sempre vê e é quem ajusta)
  conscritoRoleId: '',         // cargo dado pelo registro do bot
  approvedRoleIds: [],         // cargos entregues aos aprovados
  removeConscritoApproved: true,
  removeConscritoRejected: false,
  kickRejected: false,
  logChannelId: '',
  approvalChannelId: '',
  rankingChannelId: '',        // canal do ranking ao vivo (mensagem editada sozinha)
  acoesChannelId: '',          // canal (Discord CORE) onde o webhook repassa os relatórios de ações
  acoesWeekStart: 1,           // dia que começa a semana das metas (0=domingo, 1=segunda…)
  dmApproved: true,
  dmRejected: true,
  policeMessage: true,         // mostra a mensagem pronta para colar no Discord da Polícia
};

const SETTING_TYPES = {
  adminRoleIds: 'ids', instructorRoleIds: 'ids', approvedRoleIds: 'ids', metasRoleIds: 'ids',
  conscritoRoleId: 'id', logChannelId: 'id', approvalChannelId: 'id', rankingChannelId: 'id', acoesChannelId: 'id', acoesWeekStart: 'weekday',
  removeConscritoApproved: 'bool', removeConscritoRejected: 'bool', kickRejected: 'bool',
  dmApproved: 'bool', dmRejected: 'bool', policeMessage: 'bool',
};

function getSettings() {
  const out = { ...DEFAULT_SETTINGS };
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    if (row.key in out) out[row.key] = JSON.parse(row.value);
  }
  return out;
}

function updateSettings(patch) {
  const upsert = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );
  tx(() => {
    for (const [key, raw] of Object.entries(patch || {})) {
      const type = SETTING_TYPES[key];
      if (!type) continue;
      let v = raw;
      if (type === 'bool') v = Boolean(raw);
      if (type === 'weekday') {
        v = Number(raw);
        if (!Number.isInteger(v) || v < 0 || v > 6) throw new UserError('Dia da semana inválido.');
      }
      if (type === 'id') {
        v = String(raw || '').trim();
        if (v && !ID_RE.test(v)) throw new UserError(`ID inválido em ${key}.`);
      }
      if (type === 'ids') {
        v = [...new Set((Array.isArray(raw) ? raw : []).map(String))];
        if (v.some((x) => !ID_RE.test(x))) throw new UserError(`ID inválido em ${key}.`);
      }
      upsert.run(key, JSON.stringify(v));
    }
  });
  return getSettings();
}

// ===================== CONCURSOS =====================
function getContest(id) {
  const c = db.prepare('SELECT * FROM contests WHERE id = ?').get(id);
  if (!c) throw new UserError('Concurso não encontrado.');
  return c;
}

function assertStatus(contest, ...allowed) {
  if (!allowed.includes(contest.status)) {
    throw new UserError(`Ação indisponível: o concurso está ${STATUS_NAMES[contest.status] || contest.status}.`);
  }
}

function listContests() {
  return db.prepare(`
    SELECT c.id, c.name, c.status, c.initial_points, c.min_points, c.created_by_name, c.created_at, c.published_at,
      (SELECT COUNT(*) FROM participants p WHERE p.contest_id = c.id) AS participant_count,
      (SELECT COUNT(*) FROM participants p WHERE p.contest_id = c.id AND p.decision = 'approved') AS approved_count
    FROM contests c ORDER BY c.created_at DESC
  `).all();
}

function getContestState(id) {
  const contest = getContest(id);
  return {
    contest,
    stages: db.prepare('SELECT * FROM stages WHERE contest_id = ? ORDER BY sort, id').all(id),
    groups: db.prepare('SELECT * FROM groups WHERE contest_id = ? ORDER BY name COLLATE NOCASE').all(id),
    participants: db.prepare('SELECT * FROM participants WHERE contest_id = ? ORDER BY display_name COLLATE NOCASE').all(id),
    events: db.prepare(`
      SELECT e.*, p.display_name AS participant_name, s.name AS stage_name
      FROM events e
      JOIN participants p ON p.id = e.participant_id
      LEFT JOIN stages s ON s.id = e.stage_id
      WHERE e.contest_id = ? ORDER BY e.id DESC
    `).all(id),
    notes: db.prepare('SELECT * FROM notes WHERE contest_id = ? ORDER BY id DESC').all(id),
  };
}

function cleanMembers(members) {
  if (!Array.isArray(members) || !members.length) throw new UserError('Selecione pelo menos um participante.');
  const seen = new Set();
  return members.map((m) => {
    const id = String(m.id || '').trim();
    const name = String(m.displayName || m.name || '').trim().slice(0, 80);
    if (!ID_RE.test(id)) throw new UserError(`ID do Discord inválido: ${id || '(vazio)'}`);
    if (!name) throw new UserError(`Participante ${id} sem nome.`);
    if (seen.has(id)) throw new UserError(`Participante repetido: ${name}.`);
    seen.add(id);
    return { id, name, username: m.username || null, avatar: m.avatar || null };
  });
}

function createContest({ name, initialPoints, minPoints, createdBy, createdByName, members, stages }) {
  members = cleanMembers(members);
  name = String(name || '').trim().slice(0, 80);
  if (!name) throw new UserError('Dê um nome ao concurso.');
  return tx(() => {
    const { lastInsertRowid } = db.prepare(`
      INSERT INTO contests (name, initial_points, min_points, created_by, created_by_name, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(name, initialPoints, minPoints, createdBy, createdByName, Date.now());
    const cid = Number(lastInsertRowid);

    const insStage = db.prepare('INSERT INTO stages (contest_id, name, key, time_label, sort) VALUES (?, ?, ?, ?, ?)');
    let first = null;
    (stages || templates.stages).forEach((s, i) => {
      const r = insStage.run(cid, String(s.name).slice(0, 80), s.key || 'geral', s.time || '', i);
      if (first === null) first = Number(r.lastInsertRowid);
    });
    db.prepare('UPDATE contests SET current_stage_id = ? WHERE id = ?').run(first, cid);

    const insP = db.prepare(`
      INSERT INTO participants (contest_id, user_id, display_name, username, avatar, points) VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const m of members) insP.run(cid, m.id, m.name, m.username, m.avatar, initialPoints);
    return cid;
  });
}

function updateContestSettings({ contestId, name, minPoints }) {
  tx(() => {
    assertStatus(getContest(contestId), 'active', 'finished');
    if (name !== undefined) {
      const n = String(name).trim().slice(0, 80);
      if (!n) throw new UserError('Nome inválido.');
      db.prepare('UPDATE contests SET name = ? WHERE id = ?').run(n, contestId);
    }
    if (minPoints !== undefined) {
      const m = Math.trunc(Number(minPoints));
      if (!Number.isFinite(m)) throw new UserError('Nota mínima inválida.');
      db.prepare('UPDATE contests SET min_points = ? WHERE id = ?').run(m, contestId);
    }
  });
}

function deleteContest(contestId) {
  const c = getContest(contestId);
  if (c.status === 'applying') {
    throw new UserError('Aguarde terminar de aplicar o resultado no Discord antes de apagar.');
  }
  db.prepare('DELETE FROM contests WHERE id = ?').run(contestId);
}

// ===================== PARTICIPANTES =====================
function getParticipant(contestId, pid) {
  const p = db.prepare('SELECT * FROM participants WHERE id = ? AND contest_id = ?').get(pid, contestId);
  if (!p) throw new UserError('Participante não encontrado neste concurso.');
  return p;
}

function addParticipants({ contestId, members }) {
  members = cleanMembers(members);
  tx(() => {
    const c = getContest(contestId);
    assertStatus(c, 'active');
    const exists = db.prepare('SELECT 1 FROM participants WHERE contest_id = ? AND user_id = ?');
    const ins = db.prepare(`
      INSERT INTO participants (contest_id, user_id, display_name, username, avatar, points) VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const m of members) {
      if (exists.get(contestId, m.id)) throw new UserError(`${m.name} já está no concurso.`);
      ins.run(contestId, m.id, m.name, m.username, m.avatar, c.initial_points);
    }
  });
}

function removeParticipant({ contestId, participantId }) {
  tx(() => {
    assertStatus(getContest(contestId), 'active');
    db.prepare('DELETE FROM participants WHERE id = ? AND contest_id = ?').run(participantId, contestId);
  });
}

function refreshParticipantInfo({ contestId, userId, displayName, username, avatar }) {
  db.prepare(`
    UPDATE participants SET display_name = ?, username = ?, avatar = ? WHERE contest_id = ? AND user_id = ?
  `).run(displayName, username || null, avatar || null, contestId, userId);
}

// ===================== ETAPAS =====================
function setCurrentStage({ contestId, stageId }) {
  tx(() => {
    assertStatus(getContest(contestId), 'active');
    const s = db.prepare('SELECT 1 FROM stages WHERE id = ? AND contest_id = ?').get(stageId, contestId);
    if (!s) throw new UserError('Etapa não encontrada.');
    db.prepare('UPDATE contests SET current_stage_id = ? WHERE id = ?').run(stageId, contestId);
  });
}

function addStage({ contestId, name, key, time }) {
  name = String(name || '').trim().slice(0, 80);
  if (!name) throw new UserError('Dê um nome à etapa.');
  if (!(key in templates.stageKeys)) key = 'geral';
  tx(() => {
    assertStatus(getContest(contestId), 'active');
    const max = db.prepare('SELECT COALESCE(MAX(sort), -1) AS m FROM stages WHERE contest_id = ?').get(contestId).m;
    db.prepare('INSERT INTO stages (contest_id, name, key, time_label, sort) VALUES (?, ?, ?, ?, ?)')
      .run(contestId, name, key, String(time || '').slice(0, 10), max + 1);
  });
}

function updateStage({ contestId, stageId, name, key, time }) {
  tx(() => {
    assertStatus(getContest(contestId), 'active', 'finished');
    const s = db.prepare('SELECT * FROM stages WHERE id = ? AND contest_id = ?').get(stageId, contestId);
    if (!s) throw new UserError('Etapa não encontrada.');
    const n = name !== undefined ? String(name).trim().slice(0, 80) : s.name;
    if (!n) throw new UserError('Nome inválido.');
    const k = key !== undefined && key in templates.stageKeys ? key : s.key;
    const t = time !== undefined ? String(time).slice(0, 10) : s.time_label;
    db.prepare('UPDATE stages SET name = ?, key = ?, time_label = ? WHERE id = ?').run(n, k, t, stageId);
  });
}

function deleteStage({ contestId, stageId }) {
  tx(() => {
    const c = getContest(contestId);
    assertStatus(c, 'active');
    const used = db.prepare('SELECT COUNT(*) AS n FROM events WHERE stage_id = ?').get(stageId).n;
    if (used) throw new UserError('Essa etapa já tem pontos lançados e não pode ser apagada.');
    db.prepare('DELETE FROM stages WHERE id = ? AND contest_id = ?').run(stageId, contestId);
    if (c.current_stage_id === stageId) {
      const first = db.prepare('SELECT id FROM stages WHERE contest_id = ? ORDER BY sort, id LIMIT 1').get(contestId);
      db.prepare('UPDATE contests SET current_stage_id = ? WHERE id = ?').run(first?.id ?? null, contestId);
    }
  });
}

// ===================== GRUPOS =====================
function createGroup({ contestId, name }) {
  name = String(name || '').trim().slice(0, 40);
  if (!name) throw new UserError('Dê um nome ao grupo.');
  tx(() => {
    assertStatus(getContest(contestId), 'active');
    db.prepare('INSERT INTO groups (contest_id, name) VALUES (?, ?)').run(contestId, name);
  });
}

function renameGroup({ contestId, groupId, name }) {
  name = String(name || '').trim().slice(0, 40);
  if (!name) throw new UserError('Nome inválido.');
  db.prepare('UPDATE groups SET name = ? WHERE id = ? AND contest_id = ?').run(name, groupId, contestId);
}

function deleteGroup({ contestId, groupId }) {
  tx(() => {
    assertStatus(getContest(contestId), 'active');
    db.prepare('DELETE FROM groups WHERE id = ? AND contest_id = ?').run(groupId, contestId);
  });
}

function setGroup({ contestId, participantIds, groupId }) {
  tx(() => {
    assertStatus(getContest(contestId), 'active');
    if (groupId) {
      const g = db.prepare('SELECT 1 FROM groups WHERE id = ? AND contest_id = ?').get(groupId, contestId);
      if (!g) throw new UserError('Grupo não encontrado.');
    }
    const upd = db.prepare('UPDATE participants SET group_id = ? WHERE id = ? AND contest_id = ?');
    for (const pid of participantIds || []) upd.run(groupId || null, pid, contestId);
  });
}

// ===================== PONTOS =====================
function addPoints({ contestId, participantIds, groupId, stageId, delta, reason, instructorId, instructorName }) {
  delta = Math.trunc(Number(delta));
  if (!delta) throw new UserError('Informe um valor de pontos diferente de zero.');
  if (Math.abs(delta) > 1000) throw new UserError('Valor de pontos muito alto.');
  reason = String(reason || '').trim().slice(0, 200);
  if (!reason) throw new UserError('Informe o motivo.');

  return tx(() => {
    const c = getContest(contestId);
    assertStatus(c, 'active');
    if (stageId) {
      const s = db.prepare('SELECT 1 FROM stages WHERE id = ? AND contest_id = ?').get(stageId, contestId);
      if (!s) throw new UserError('Etapa não encontrada.');
    }

    let targets;
    let groupName = null;
    if (groupId) {
      const g = db.prepare('SELECT * FROM groups WHERE id = ? AND contest_id = ?').get(groupId, contestId);
      if (!g) throw new UserError('Grupo não encontrado.');
      groupName = g.name;
      targets = db.prepare(
        'SELECT * FROM participants WHERE contest_id = ? AND group_id = ? AND eliminated_at IS NULL'
      ).all(contestId, groupId);
      if (!targets.length) throw new UserError('Esse grupo não tem participantes ativos.');
    } else {
      if (!participantIds?.length) throw new UserError('Selecione pelo menos um participante.');
      targets = participantIds.map((pid) => getParticipant(contestId, pid));
      const elim = targets.find((p) => p.eliminated_at);
      if (elim) throw new UserError(`${elim.display_name} foi eliminado e não recebe mais pontos.`);
    }

    const upd = db.prepare('UPDATE participants SET points = points + ? WHERE id = ?');
    const ins = db.prepare(`
      INSERT INTO events (contest_id, participant_id, stage_id, instructor_id, instructor_name, delta, reason, group_name, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const now = Date.now();
    const eventIds = [];
    for (const p of targets) {
      upd.run(delta, p.id);
      const r = ins.run(contestId, p.id, stageId || null, instructorId, instructorName, delta, reason, groupName, now);
      eventIds.push(Number(r.lastInsertRowid));
    }
    return { count: targets.length, eventIds };
  });
}

function undoEvent({ contestId, eventId, userId, userName, isAdmin }) {
  tx(() => {
    assertStatus(getContest(contestId), 'active');
    const ev = db.prepare('SELECT * FROM events WHERE id = ? AND contest_id = ?').get(eventId, contestId);
    if (!ev) throw new UserError('Lançamento não encontrado.');
    if (ev.undone_by_name) throw new UserError('Esse lançamento já foi desfeito.');
    if (!isAdmin && ev.instructor_id !== userId) throw new UserError('Você só pode desfazer os seus próprios lançamentos.');
    db.prepare('UPDATE participants SET points = points - ? WHERE id = ?').run(ev.delta, ev.participant_id);
    db.prepare('UPDATE events SET undone_by_name = ? WHERE id = ?').run(userName, ev.id);
  });
}

// ===================== OBSERVAÇÕES =====================
function addNote({ contestId, participantId, authorId, authorName, text }) {
  text = String(text || '').trim().slice(0, 1000);
  if (!text) throw new UserError('Escreva a observação.');
  tx(() => {
    assertStatus(getContest(contestId), 'active', 'finished');
    getParticipant(contestId, participantId);
    db.prepare(`
      INSERT INTO notes (contest_id, participant_id, author_id, author_name, text, created_at) VALUES (?, ?, ?, ?, ?, ?)
    `).run(contestId, participantId, authorId, authorName, text, Date.now());
  });
}

function deleteNote({ contestId, noteId, userId, isAdmin }) {
  const n = db.prepare('SELECT * FROM notes WHERE id = ? AND contest_id = ?').get(noteId, contestId);
  if (!n) throw new UserError('Observação não encontrada.');
  if (!isAdmin && n.author_id !== userId) throw new UserError('Você só pode apagar as suas observações.');
  assertStatus(getContest(contestId), 'active', 'finished');
  db.prepare('DELETE FROM notes WHERE id = ?').run(noteId);
}

// ===================== CHAMADA =====================
function setAttendance({ contestId, participantIds, present }) {
  const v = present === null ? null : present ? 1 : 0;
  tx(() => {
    assertStatus(getContest(contestId), 'active');
    const upd = db.prepare('UPDATE participants SET present = ? WHERE id = ? AND contest_id = ?');
    for (const pid of participantIds || []) upd.run(v, pid, contestId);
  });
}

function setTermSigned({ contestId, participantIds, signed }) {
  tx(() => {
    assertStatus(getContest(contestId), 'active');
    const upd = db.prepare('UPDATE participants SET term_signed = ? WHERE id = ? AND contest_id = ?');
    for (const pid of participantIds || []) upd.run(signed ? 1 : 0, pid, contestId);
  });
}

// ===================== ELIMINAÇÃO =====================
function eliminate({ contestId, participantId, reason, by }) {
  reason = String(reason || '').trim().slice(0, 200);
  if (!reason) throw new UserError('Informe o motivo da eliminação.');
  tx(() => {
    const c = getContest(contestId);
    assertStatus(c, 'active', 'finished');
    const p = getParticipant(contestId, participantId);
    if (p.eliminated_at) throw new UserError('Participante já está eliminado.');
    db.prepare(`
      UPDATE participants SET eliminated_at = ?, eliminated_reason = ?, eliminated_by = ?, decision = CASE WHEN ? = 'finished' THEN 'rejected' ELSE decision END
      WHERE id = ?
    `).run(Date.now(), reason, by, c.status, participantId);
  });
}

function uneliminate({ contestId, participantId }) {
  tx(() => {
    const c = getContest(contestId);
    assertStatus(c, 'active', 'finished');
    const p = getParticipant(contestId, participantId);
    const decision = c.status === 'finished' ? (p.points >= c.min_points ? 'approved' : 'rejected') : 'pending';
    db.prepare(`
      UPDATE participants SET eliminated_at = NULL, eliminated_reason = NULL, eliminated_by = NULL, decision = ? WHERE id = ?
    `).run(decision, participantId);
  });
}

// ===================== ENCERRAMENTO E DECISÃO =====================
const AUTO_DECISION = `
  UPDATE participants SET decision = CASE
    WHEN eliminated_at IS NOT NULL THEN 'rejected'
    WHEN points >= ? THEN 'approved' ELSE 'rejected' END
  WHERE contest_id = ?`;

function finishContest(contestId) {
  tx(() => {
    const c = getContest(contestId);
    assertStatus(c, 'active');
    db.prepare(`UPDATE contests SET status = 'finished', finished_at = ? WHERE id = ?`).run(Date.now(), contestId);
    db.prepare(AUTO_DECISION).run(c.min_points, contestId);
  });
}

function reopenContest(contestId) {
  tx(() => {
    assertStatus(getContest(contestId), 'finished');
    db.prepare(`UPDATE contests SET status = 'active', finished_at = NULL WHERE id = ?`).run(contestId);
    db.prepare(`UPDATE participants SET decision = 'pending' WHERE contest_id = ?`).run(contestId);
  });
}

function setDecisions({ contestId, decisions }) {
  tx(() => {
    assertStatus(getContest(contestId), 'finished');
    const upd = db.prepare('UPDATE participants SET decision = ? WHERE id = ? AND contest_id = ?');
    for (const [pid, d] of Object.entries(decisions || {})) {
      if (!['approved', 'rejected'].includes(d)) throw new UserError('Decisão inválida.');
      const p = getParticipant(contestId, Number(pid));
      if (d === 'approved' && p.eliminated_at) throw new UserError(`${p.display_name} foi eliminado. Desfaça a eliminação antes de aprovar.`);
      upd.run(d, p.id, contestId);
    }
  });
}

function applyMinimum(contestId) {
  tx(() => {
    const c = getContest(contestId);
    assertStatus(c, 'finished');
    db.prepare(AUTO_DECISION).run(c.min_points, contestId);
  });
}

/** Trava o concurso enquanto aplica no Discord (evita aplicar duas vezes). */
function lockForApply(contestId) {
  const { changes } = db.prepare(`UPDATE contests SET status = 'applying' WHERE id = ? AND status = 'finished'`).run(contestId);
  if (!changes) assertStatus(getContest(contestId), 'finished');
}

function unlockApply(contestId) {
  db.prepare(`UPDATE contests SET status = 'finished' WHERE id = ? AND status = 'applying'`).run(contestId);
}

function markPublished({ contestId, publishedBy, notes, result }) {
  tx(() => {
    db.prepare(`UPDATE contests SET status = 'published', published_at = ?, published_by = ?, apply_result = ? WHERE id = ?`)
      .run(Date.now(), publishedBy, JSON.stringify(result || {}), contestId);
    const upd = db.prepare('UPDATE participants SET result_note = ? WHERE id = ?');
    for (const [pid, note] of Object.entries(notes || {})) upd.run(note, Number(pid));
  });
}

function updateApplyResult(contestId, result) {
  db.prepare('UPDATE contests SET apply_result = ? WHERE id = ?').run(JSON.stringify(result || {}), contestId);
}

// ===================== HISTÓRICO =====================
/** Participações anteriores (concursos finalizados) de cada usuário. */
function getHistory(userIds, excludeContestId = 0) {
  const out = {};
  if (!userIds.length) return out;
  const rows = db.prepare(`
    SELECT p.user_id, p.decision, p.points, p.eliminated_reason, c.id AS contest_id, c.name, c.published_at
    FROM participants p JOIN contests c ON c.id = p.contest_id
    WHERE c.status = 'published' AND c.id <> ? AND p.user_id IN (${userIds.map(() => '?').join(',')})
    ORDER BY c.published_at DESC
  `).all(excludeContestId, ...userIds);
  for (const r of rows) (out[r.user_id] ||= []).push(r);
  return out;
}

// ===================== MOTIVOS =====================
function listReasons() {
  return db.prepare('SELECT * FROM reasons ORDER BY stage_key, delta ASC, label COLLATE NOCASE').all();
}

function addReason({ stageKey, label, delta }) {
  label = String(label || '').trim().slice(0, 60);
  delta = Math.trunc(Number(delta));
  if (!label) throw new UserError('Informe o nome do motivo.');
  if (!delta) throw new UserError('Informe um valor diferente de zero.');
  if (!(stageKey in templates.stageKeys)) stageKey = 'geral';
  db.prepare('INSERT INTO reasons (stage_key, label, delta) VALUES (?, ?, ?)').run(stageKey, label, delta);
}

function setRankingMessage(contestId, channelId, messageId) {
  db.prepare('UPDATE contests SET ranking_channel_id = ?, ranking_message_id = ? WHERE id = ?').run(channelId || null, messageId || null, contestId);
}

function activeContestIds() {
  return db.prepare("SELECT id FROM contests WHERE status IN ('active', 'finished')").all().map((r) => r.id);
}

function getAcaoOverrides(ids) {
  if (!ids.length) return [];
  const all = db.prepare('SELECT * FROM acao_overrides').all();
  const set = new Set(ids);
  return all.filter((o) => set.has(o.report_id));
}

function setAcaoOverride({ reportId, result, ignored, by }) {
  if (!/^\d{15,22}$/.test(String(reportId))) throw new UserError('Relatório inválido.');
  if (result != null && !['won', 'lost'].includes(result)) throw new UserError('Resultado inválido.');
  if (result == null && !ignored) {
    db.prepare('DELETE FROM acao_overrides WHERE report_id = ?').run(String(reportId));
    return;
  }
  db.prepare(`INSERT INTO acao_overrides (report_id, result, ignored, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(report_id) DO UPDATE SET result = excluded.result, ignored = excluded.ignored, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .run(String(reportId), result ?? null, ignored ? 1 : 0, by || '', Date.now());
}

function deleteReason(id) {
  db.prepare('DELETE FROM reasons WHERE id = ?').run(id);
}

module.exports = {
  db, DB_FILE, UserError, ID_RE,
  getSettings, updateSettings,
  listContests, getContest, getContestState, createContest, updateContestSettings, deleteContest,
  getParticipant, addParticipants, removeParticipant, refreshParticipantInfo,
  setCurrentStage, addStage, updateStage, deleteStage,
  createGroup, renameGroup, deleteGroup, setGroup,
  addPoints, undoEvent, addNote, deleteNote, setAttendance, setTermSigned,
  eliminate, uneliminate, finishContest, reopenContest, setDecisions, applyMinimum,
  lockForApply, unlockApply, markPublished, updateApplyResult, getHistory,
  listReasons, addReason, deleteReason, setRankingMessage, activeContestIds,
  getAcaoOverrides, setAcaoOverride,
};
