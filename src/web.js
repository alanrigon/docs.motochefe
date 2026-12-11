const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const cookieSession = require('cookie-session');
const { Server } = require('socket.io');
const { config } = require('./config');
const db = require('./db');
const discord = require('./discord-api');
const msg = require('./messages');
const backup = require('./backup');
const templates = require('./templates');
const { buildCoreNickname } = require('./nickname');
const ranking = require('./ranking');
const acoes = require('./acoes');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.set('trust proxy', 1);
const sessionMiddleware = cookieSession({
  name: 'core_sess',
  keys: [config.sessionSecret],
  maxAge: 12 * 60 * 60 * 1000,
  sameSite: 'lax',
  secure: config.publicUrl.startsWith('https://'),
  httpOnly: true,
});
app.use(sessionMiddleware);
app.use(express.json({ limit: '300kb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

const redirectUri = `${config.publicUrl}/auth/callback`;
const intersects = (a, b) => a.some((x) => b.includes(x));

// =================== ACESSO (conferido ao vivo pelos cargos no Discord) ===================
/**
 * Retorna { role: 'admin'|'instructor'|'viewer', canMetas, name, avatar } ou null.
 * 'viewer' = só tem um cargo liberado para ver o 📊 Metas CORE (não vê os concursos).
 */
async function resolveAccess(userId) {
  const member = await discord.getMember(userId).catch(() => null);
  const s = db.getSettings();
  const roles = member?.roles || [];
  let role = null;
  if (config.adminUserIds.includes(userId)) role = 'admin';
  else if (intersects(roles, s.adminRoleIds)) role = 'admin';
  else if (intersects(roles, s.instructorRoleIds)) role = 'instructor';
  const canMetas = role === 'admin' || intersects(roles, s.metasRoleIds || []);
  if (!role && canMetas) role = 'viewer';
  if (!role) return null;
  return { role, canMetas, name: member?.displayName, avatar: member?.avatar };
}

// =================== LOGIN COM DISCORD ===================
app.get('/auth/login', (req, res) => {
  const state = crypto.randomBytes(16).toString('hex');
  req.session.oauthState = state;
  const params = new URLSearchParams({
    client_id: config.clientId, response_type: 'code', redirect_uri: redirectUri,
    scope: 'identify', state, prompt: 'none',
  });
  res.redirect(`https://discord.com/oauth2/authorize?${params}`);
});

app.get('/auth/callback', async (req, res) => {
  const { code, state } = req.query;
  if (!code || !state || state !== req.session.oauthState) return res.redirect('/?erro=login');
  req.session.oauthState = null;
  try {
    const tokenRes = await fetch('https://discord.com/api/v10/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.clientId, client_secret: config.clientSecret,
        grant_type: 'authorization_code', code: String(code), redirect_uri: redirectUri,
      }),
    });
    if (!tokenRes.ok) throw new Error(`token ${tokenRes.status}`);
    const { access_token: accessToken } = await tokenRes.json();
    const userRes = await fetch('https://discord.com/api/v10/users/@me', { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!userRes.ok) throw new Error(`user ${userRes.status}`);
    const user = await userRes.json();

    discord.invalidate(user.id);
    const access = await resolveAccess(user.id);
    if (!access) return res.redirect('/?erro=sem-permissao');
    req.session.user = {
      id: user.id,
      name: access.name || user.global_name || user.username,
      avatar: access.avatar || discord.avatarUrl(user),
    };
    res.redirect('/');
  } catch (err) {
    console.error('Erro no login:', err.message);
    res.redirect('/?erro=login');
  }
});

app.get('/auth/logout', (req, res) => {
  req.session = null;
  res.redirect('/');
});

// =================== MIDDLEWARES ===================
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const requireStaff = wrap(async (req, res, next) => {
  const u = req.session?.user;
  if (!u) return res.status(401).json({ error: 'Faça login.' });
  const access = await resolveAccess(u.id);
  if (!access) {
    req.session = null;
    return res.status(403).json({ error: 'Você não tem mais permissão para acessar o painel.' });
  }
  req.user = { ...u, name: access.name || u.name, avatar: access.avatar || u.avatar, role: access.role, canMetas: access.canMetas };
  next();
});

/** Quem só vê as Metas não acessa concursos, motivos, membros etc. */
function blockViewer(req, res, next) {
  if (req.user?.role === 'viewer' && !/^\/(me|acoes)(\/|$)/.test(req.path)) {
    return res.status(403).json({ error: 'Seu acesso é só ao 📊 Metas CORE.', adminOnly: true });
  }
  next();
}

function requireMetas(req, res, next) {
  if (!req.user?.canMetas) return res.status(403).json({ error: 'Você não tem acesso às Metas CORE.', adminOnly: true });
  next();
}

function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Apenas o Comando pode fazer isso.', adminOnly: true });
  next();
}

const id = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new db.UserError('ID inválido.');
  return n;
};

// =================== ESTADO COMPLETO ===================
function fullState(contestId) {
  const st = db.getContestState(contestId);
  const history = db.getHistory(st.participants.map((p) => p.user_id), contestId);
  st.totals = msg.stageTotals(st);
  st.participants = st.participants.map((p) => {
    const { nickname, warning } = buildCoreNickname(p.display_name, { tag: config.coreTag });
    return { ...p, new_nickname: nickname, nick_warning: warning, history: history[p.user_id] || [] };
  });
  st.contest.apply_result = st.contest.apply_result ? JSON.parse(st.contest.apply_result) : null;
  if (st.contest.status === 'published' && db.getSettings().policeMessage) {
    st.policeText = msg.buildPoliceText(st, { at: st.contest.published_at });
  }
  return st;
}

// =================== TEMPO REAL ===================
const room = (cid) => `contest:${cid}`;

function broadcastContest(cid) {
  try {
    io.to(room(cid)).emit('contest:state', fullState(cid));
  } catch {
    io.to(room(cid)).emit('contest:deleted', cid);
  }
  io.to('staff').emit('contests:list', db.listContests());
  ranking.schedule(cid);
}

async function broadcastPresence(cid) {
  const sockets = await io.in(room(cid)).fetchSockets();
  const users = new Map();
  for (const s of sockets) users.set(s.data.user.id, s.data.user);
  io.to(room(cid)).emit('presence', [...users.values()]);
}

io.engine.use(sessionMiddleware);
io.use(async (socket, next) => {
  const u = socket.request.session?.user;
  if (!u) return next(new Error('unauthorized'));
  const access = await resolveAccess(u.id).catch(() => null);
  if (!access) return next(new Error('unauthorized'));
  socket.data.user = { id: u.id, name: access.name || u.name, avatar: access.avatar || u.avatar, role: access.role };
  if (access.role === 'viewer') socket.data.viewer = true;
  next();
});

function leaveRooms(socket) {
  for (const r of [...socket.rooms]) {
    if (!r.startsWith('contest:')) continue;
    socket.leave(r);
    broadcastPresence(r.split(':')[1]);
  }
}

io.on('connection', (socket) => {
  if (!socket.data.viewer) socket.join('staff');
  socket.on('join', (cid) => {
    if (socket.data.viewer) return; // só Metas: não entra em concursos
    leaveRooms(socket);
    cid = Number(cid);
    if (!cid) return;
    socket.join(room(cid));
    try {
      socket.emit('contest:state', fullState(cid));
    } catch {
      socket.emit('contest:deleted', cid);
    }
    broadcastPresence(cid);
  });
  socket.on('leave', () => leaveRooms(socket));
  socket.on('disconnecting', () => {
    const rooms = [...socket.rooms].filter((r) => r.startsWith('contest:'));
    setImmediate(() => rooms.forEach((r) => broadcastPresence(r.split(':')[1])));
  });
});

// =================== API ===================
const api = express.Router();
api.use(requireStaff);
api.use(blockViewer);
const A = requireAdmin;

api.get('/me', (req, res) => {
  const s = db.getSettings();
  res.json({
    ...req.user,
    defaults: { initial: config.defaultInitialPoints, min: config.defaultMinPoints },
    stageKeys: templates.stageKeys,
    eliminationReasons: templates.eliminationReasons,
    setupMissing: [
      !s.conscritoRoleId && 'cargo Conscrito',
      !s.approvedRoleIds.length && 'cargos dos aprovados',
      !s.logChannelId && 'canal de log',
      !s.approvalChannelId && 'canal de aprovados',
    ].filter(Boolean),
  });
});

// ----- Configurações (Comando) -----
api.get('/settings', A, wrap(async (req, res) => {
  const meta = await discord.getGuildMeta({ fresh: req.query.fresh === '1' });
  const s = db.getSettings();
  const warnings = [];
  try {
    const botPos = await discord.getBotTopRolePosition();
    const pos = new Map(meta.allRoles.map((r) => [r.id, r.position]));
    const named = new Map(meta.roles.map((r) => [r.id, r.name]));
    for (const rid of [...s.approvedRoleIds, s.conscritoRoleId].filter(Boolean)) {
      if ((pos.get(rid) ?? 0) >= botPos) warnings.push(`O cargo "${named.get(rid) || rid}" está acima do cargo do bot. Arraste o cargo do bot para cima.`);
    }
  } catch (err) {
    warnings.push(`Não consegui conferir a hierarquia de cargos: ${err.message}`);
  }
  res.json({ settings: s, guild: { name: meta.name, icon: meta.icon }, roles: meta.roles, channels: meta.channels, warnings, adminUserIds: config.adminUserIds });
}));

api.put('/settings', A, (req, res) => {
  const s = db.updateSettings(req.body || {});
  for (const cid of db.activeContestIds()) ranking.schedule(cid, { now: true });
  acoes.clearCache();
  res.json({ settings: s });
});

// ----- Metas semanais (relatórios de ações) — só Comando -----
api.get('/acoes', requireMetas, wrap(async (req, res) => {
  const ref = req.query.ref ? Number(req.query.ref) : Date.now();
  if (!Number.isFinite(ref)) throw new db.UserError('Data inválida.');
  const week = await acoes.weekReport({ ref, fresh: req.query.fresh === '1', onlyCore: req.query.all !== '1' });
  res.json(week);
}));

api.post('/acoes/:rid', A, wrap(async (req, res) => {
  const { result = null, ignored = false } = req.body || {};
  db.setAcaoOverride({ reportId: req.params.rid, result, ignored, by: req.user.name });
  res.json({ ok: true });
}));

api.get('/acoes/export.csv', requireMetas, wrap(async (req, res) => {
  const ref = req.query.ref ? Number(req.query.ref) : Date.now();
  const week = await acoes.weekReport({ ref, onlyCore: req.query.all !== '1' });
  const day = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' }).format(week.start).replace('/', '-');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="metas-core-semana-${day}.csv"`);
  res.send(acoes.buildCSV(week));
}));

// ----- Membros do Discord -----
async function withHistory(members) {
  const h = db.getHistory(members.map((m) => m.id));
  return members.map((m) => ({ ...m, history: h[m.id] || [] }));
}

api.get('/members', A, wrap(async (req, res) => {
  const s = db.getSettings();
  if (!s.conscritoRoleId) throw new db.UserError('Configure o cargo Conscrito em ⚙️ Configurações.');
  const all = await discord.listMembers({ fresh: req.query.fresh === '1' });
  const list = all
    .filter((m) => !m.bot && m.roles.includes(s.conscritoRoleId))
    .map(({ roles, ...m }) => m)
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'pt-BR', { numeric: true }));
  res.json(await withHistory(list));
}));

api.post('/members/resolve', A, wrap(async (req, res) => {
  const ids = [...new Set((req.body?.ids || []).map(String))].slice(0, 50);
  const out = [];
  for (const uid of ids) {
    if (!db.ID_RE.test(uid)) { out.push({ id: uid, error: 'ID inválido' }); continue; }
    const m = await discord.getMember(uid, { fresh: true });
    if (!m) out.push({ id: uid, error: 'Não está no servidor da C.O.R.E' });
    else { const { roles, ...rest } = m; out.push(rest); }
  }
  res.json(await withHistory(out.filter((m) => !m.error)).then((ok) => [...ok, ...out.filter((m) => m.error)]));
}));

async function membersFromIds(ids) {
  const out = [];
  for (const uid of [...new Set((ids || []).map(String))]) {
    const m = await discord.getMember(uid);
    if (!m) throw new db.UserError(`O usuário ${uid} não está no servidor da C.O.R.E.`);
    out.push(m);
  }
  return out;
}

// ----- Concursos -----
api.get('/contests', (req, res) => res.json(db.listContests()));

api.post('/contests', A, wrap(async (req, res) => {
  const { name, initialPoints, minPoints, memberIds } = req.body || {};
  const initial = Math.trunc(Number(initialPoints ?? config.defaultInitialPoints));
  const min = Math.trunc(Number(minPoints ?? config.defaultMinPoints));
  if (!Number.isFinite(initial) || !Number.isFinite(min)) throw new db.UserError('Pontuação inválida.');
  const members = await membersFromIds(memberIds);
  const cid = db.createContest({ name, initialPoints: initial, minPoints: min, createdBy: req.user.id, createdByName: req.user.name, members });
  broadcastContest(cid);
  res.json({ id: cid });
}));

api.get('/contests/:id', (req, res) => res.json(fullState(id(req.params.id))));

/** Atalho: executa a ação no banco, avisa todos em tempo real e responde ok. */
const act = (fn) => wrap(async (req, res) => {
  const cid = id(req.params.id);
  const result = await fn(cid, req);
  broadcastContest(cid);
  res.json({ ok: true, ...(result && typeof result === 'object' ? result : {}) });
});

api.patch('/contests/:id', A, act((cid, req) => db.updateContestSettings({ contestId: cid, name: req.body?.name, minPoints: req.body?.minPoints })));

api.delete('/contests/:id', A, (req, res) => {
  const cid = id(req.params.id);
  // Concurso finalizado: guarda um backup antes de apagar, para poder recuperar se precisar.
  if (db.getContest(cid).status === 'published') backup.makeBackup(`antes-apagar-${cid}`);
  db.deleteContest(cid);
  io.to(room(cid)).emit('contest:deleted', cid);
  io.to('staff').emit('contests:list', db.listContests());
  res.json({ ok: true });
});

// participantes
api.post('/contests/:id/participants', A, act(async (cid, req) => {
  db.addParticipants({ contestId: cid, members: await membersFromIds(req.body?.memberIds) });
}));
api.delete('/contests/:id/participants/:pid', A, act((cid, req) => db.removeParticipant({ contestId: cid, participantId: id(req.params.pid) })));

// etapas
api.post('/contests/:id/current-stage', act((cid, req) => db.setCurrentStage({ contestId: cid, stageId: id(req.body?.stageId) })));
api.post('/contests/:id/stages', A, act((cid, req) => db.addStage({ contestId: cid, ...req.body })));
api.patch('/contests/:id/stages/:sid', A, act((cid, req) => db.updateStage({ contestId: cid, stageId: id(req.params.sid), ...req.body })));
api.delete('/contests/:id/stages/:sid', A, act((cid, req) => db.deleteStage({ contestId: cid, stageId: id(req.params.sid) })));

// grupos
api.post('/contests/:id/groups', act((cid, req) => db.createGroup({ contestId: cid, name: req.body?.name })));
api.patch('/contests/:id/groups/:gid', act((cid, req) => db.renameGroup({ contestId: cid, groupId: id(req.params.gid), name: req.body?.name })));
api.delete('/contests/:id/groups/:gid', act((cid, req) => db.deleteGroup({ contestId: cid, groupId: id(req.params.gid) })));
api.post('/contests/:id/groups/assign', act((cid, req) => db.setGroup({
  contestId: cid, participantIds: (req.body?.participantIds || []).map(id), groupId: req.body?.groupId ? id(req.body.groupId) : null,
})));

// pontos
api.post('/contests/:id/points', act((cid, req) => {
  const b = req.body || {};
  const { count, eventIds } = db.addPoints({
    contestId: cid,
    participantIds: b.groupId ? null : (b.participantIds || []).map(id),
    groupId: b.groupId ? id(b.groupId) : null,
    stageId: b.stageId ? id(b.stageId) : null,
    delta: b.delta, reason: b.reason, instructorId: req.user.id, instructorName: req.user.name,
  });
  return { count, eventIds };
}));
api.post('/contests/:id/events/:eid/undo', act((cid, req) => db.undoEvent({
  contestId: cid, eventId: id(req.params.eid), userId: req.user.id, userName: req.user.name, isAdmin: req.user.role === 'admin',
})));

// observações
api.post('/contests/:id/notes', act((cid, req) => db.addNote({
  contestId: cid, participantId: id(req.body?.participantId), authorId: req.user.id, authorName: req.user.name, text: req.body?.text,
})));
api.delete('/contests/:id/notes/:nid', act((cid, req) => db.deleteNote({
  contestId: cid, noteId: id(req.params.nid), userId: req.user.id, isAdmin: req.user.role === 'admin',
})));

// chamada
api.post('/contests/:id/attendance', act((cid, req) => db.setAttendance({
  contestId: cid, participantIds: (req.body?.participantIds || []).map(id), present: req.body?.present ?? null,
})));
api.post('/contests/:id/term', act((cid, req) => db.setTermSigned({
  contestId: cid, participantIds: (req.body?.participantIds || []).map(id), signed: !!req.body?.signed,
})));

// eliminação (Comando)
api.post('/contests/:id/participants/:pid/eliminate', A, act((cid, req) => db.eliminate({
  contestId: cid, participantId: id(req.params.pid), reason: req.body?.reason, by: req.user.name,
})));
api.post('/contests/:id/participants/:pid/uneliminate', A, act((cid, req) => db.uneliminate({ contestId: cid, participantId: id(req.params.pid) })));

// atualiza nomes/fotos a partir do Discord (para a prévia do novo apelido ficar exata)
async function refreshNames(cid) {
  const st = db.getContestState(cid);
  const all = await discord.listMembers({ fresh: true }).catch(() => null);
  if (!all) return;
  const map = new Map(all.map((m) => [m.id, m]));
  for (const p of st.participants) {
    const m = map.get(p.user_id);
    if (m) db.refreshParticipantInfo({ contestId: cid, userId: p.user_id, displayName: m.displayName, username: m.username, avatar: m.avatar });
  }
}

// encerramento e decisão (Comando)
api.post('/contests/:id/finish', A, act(async (cid) => {
  await refreshNames(cid);
  db.finishContest(cid);
}));
api.post('/contests/:id/reopen', A, act((cid) => db.reopenContest(cid)));
api.post('/contests/:id/decisions', A, act((cid, req) => db.setDecisions({ contestId: cid, decisions: req.body?.decisions })));
api.post('/contests/:id/apply-minimum', A, act((cid) => db.applyMinimum(cid)));
api.post('/contests/:id/refresh-names', A, act((cid) => refreshNames(cid)));

// ----- Aplicar resultado no Discord (Comando) -----
async function applyResults(cid, publishedBy) {
  const s = db.getSettings();
  const meta = await discord.getGuildMeta({ fresh: true });
  const st = db.getContestState(cid);
  const approved = st.participants.filter((p) => p.decision === 'approved');
  const others = st.participants.filter((p) => p.decision !== 'approved');
  const total = st.participants.length;
  let done = 0;
  const notes = {};
  const errors = [];
  const reason = `Recrutamento C.O.R.E: ${st.contest.name} (por ${publishedBy})`;
  const progress = (name) => io.to(room(cid)).emit('apply:progress', { done, total, name });

  for (const p of approved) {
    progress(p.display_name);
    const parts = [];
    const m = await discord.getMember(p.user_id, { fresh: true });
    if (!m) {
      notes[p.id] = '⚠️ Saiu do servidor';
      errors.push(`${p.display_name}: saiu do servidor.`);
      done++;
      continue;
    }
    for (const rid of s.approvedRoleIds) {
      try { await discord.addRole(p.user_id, rid, reason); } catch (e) { errors.push(`${p.display_name}: cargo não entregue (${e.message}).`); parts.push('⚠️ falha no cargo'); }
    }
    if (s.approvedRoleIds.length && !parts.length) parts.push('Cargo entregue');
    if (s.removeConscritoApproved && s.conscritoRoleId && m.roles.includes(s.conscritoRoleId)) {
      try { await discord.removeRole(p.user_id, s.conscritoRoleId, reason); } catch (e) { errors.push(`${p.display_name}: não removi o Conscrito (${e.message}).`); }
    }
    const { nickname, warning } = buildCoreNickname(m.displayName, { tag: config.coreTag });
    if (!nickname) {
      parts.push(`⚠️ apelido não alterado: ${warning}`);
      errors.push(`${p.display_name}: ${warning}`);
    } else if (m.id === meta.ownerId) {
      parts.push('⚠️ dono do servidor: altere o apelido manualmente');
    } else if (nickname !== m.displayName) {
      try {
        await discord.setNickname(p.user_id, nickname, reason);
        parts.push(`Apelido: ${nickname}`);
        if (warning) parts.push(`⚠️ ${warning}`);
      } catch (e) {
        parts.push('⚠️ falha no apelido');
        errors.push(`${p.display_name}: apelido não alterado (${e.message}).`);
      }
    }
    if (s.dmApproved) {
      try { await discord.sendDM(p.user_id, msg.buildDM('approved', st, p)); parts.push('DM enviada'); } catch (e) { parts.push('DM bloqueada'); }
    }
    notes[p.id] = parts.join(' • ');
    done++;
  }

  for (const p of others) {
    progress(p.display_name);
    const parts = [p.eliminated_at ? `Eliminado: ${p.eliminated_reason}` : 'Reprovado'];
    const m = await discord.getMember(p.user_id, { fresh: true });
    if (m) {
      if (s.dmRejected) {
        try { await discord.sendDM(p.user_id, msg.buildDM('rejected', st, p)); parts.push('DM enviada'); } catch { parts.push('DM bloqueada'); }
      }
      if (s.removeConscritoRejected && s.conscritoRoleId && m.roles.includes(s.conscritoRoleId)) {
        try { await discord.removeRole(p.user_id, s.conscritoRoleId, reason); parts.push('Conscrito removido'); } catch (e) { errors.push(`${p.display_name}: não removi o Conscrito (${e.message}).`); }
      }
      if (s.kickRejected) {
        try { await discord.kick(p.user_id, reason); parts.push('Removido do servidor'); } catch (e) { errors.push(`${p.display_name}: não consegui remover do servidor (${e.message}).`); }
      }
    }
    notes[p.id] = parts.join(' • ');
    done++;
  }
  progress('Enviando mensagens');

  const result = { errors, logSent: false, approvalSent: false };
  const fresh = db.getContestState(cid);
  if (s.logChannelId) {
    try {
      for (const payload of msg.buildLogPayloads(fresh, { publishedBy, guildIcon: meta.icon })) await discord.sendMessage(s.logChannelId, payload);
      result.logSent = true;
    } catch (e) { errors.push(`Log não enviada: ${e.message}`); }
  } else errors.push('Canal de log não configurado: a log não foi enviada.');
  if (s.approvalChannelId && approved.length) {
    try {
      for (const payload of msg.buildApprovalPayloads(fresh, { roleIds: s.approvedRoleIds })) await discord.sendMessage(s.approvalChannelId, payload);
      result.approvalSent = true;
    } catch (e) { errors.push(`Mensagem de aprovação não enviada: ${e.message}`); }
  }

  db.markPublished({ contestId: cid, publishedBy, notes, result });
  try { backup.makeBackup('finalizado'); } catch (e) { console.error('Backup pós-finalização falhou:', e.message); }
  discord.invalidate();
}

api.post('/contests/:id/apply', A, wrap(async (req, res) => {
  const cid = id(req.params.id);
  const s = db.getSettings();
  if (!s.approvedRoleIds.length) throw new db.UserError('Configure os cargos dos aprovados em ⚙️ Configurações.');
  const st = db.getContestState(cid);
  if (st.participants.some((p) => p.decision === 'pending')) throw new db.UserError('Ainda há participantes sem decisão.');
  db.lockForApply(cid);
  broadcastContest(cid);
  res.json({ ok: true });
  applyResults(cid, req.user.name).catch((err) => {
    console.error('Falha ao aplicar resultado:', err);
    db.unlockApply(cid);
    io.to(room(cid)).emit('apply:error', err.message);
  }).finally(() => broadcastContest(cid));
}));

api.post('/contests/:id/resend', A, act(async (cid, req) => {
  const s = db.getSettings();
  const st = db.getContestState(cid);
  if (st.contest.status !== 'published') throw new db.UserError('O concurso ainda não foi finalizado.');
  const meta = await discord.getGuildMeta();
  const result = st.contest.apply_result ? JSON.parse(st.contest.apply_result) : {};
  try {
    if (req.body?.what === 'approval') {
      if (!s.approvalChannelId) throw new Error('canal de aprovados não configurado');
      for (const p of msg.buildApprovalPayloads(st, { roleIds: s.approvedRoleIds })) await discord.sendMessage(s.approvalChannelId, p);
      result.approvalSent = true;
    } else {
      if (!s.logChannelId) throw new Error('canal de log não configurado');
      for (const p of msg.buildLogPayloads(st, { publishedBy: st.contest.published_by, guildIcon: meta.icon, at: st.contest.published_at })) await discord.sendMessage(s.logChannelId, p);
      result.logSent = true;
    }
  } catch (e) {
    throw new db.UserError(`Falha ao enviar: ${e.message}`);
  }
  db.updateApplyResult(cid, result);
}));

// ----- Exportação e backup -----
api.get('/contests/:id/export.csv', (req, res) => {
  const st = db.getContestState(id(req.params.id));
  const file = `${st.contest.name.replace(/[^\w\-À-ú ]+/g, '').trim() || 'concurso'}.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file)}`);
  res.send(msg.buildCSV(st));
});

api.get('/backup', A, (req, res) => {
  const file = backup.backupForDownload();
  res.download(file, path.basename(file), () => fs.unlink(file, () => {}));
});

// ----- Motivos -----
api.get('/reasons', (req, res) => res.json(db.listReasons()));
api.post('/reasons', A, (req, res) => {
  db.addReason(req.body || {});
  io.to('staff').emit('reasons', db.listReasons());
  res.json({ ok: true });
});
api.delete('/reasons/:rid', A, (req, res) => {
  db.deleteReason(id(req.params.rid));
  io.to('staff').emit('reasons', db.listReasons());
  res.json({ ok: true });
});

app.use('/api', api);

app.use((err, req, res, next) => {
  if (err instanceof db.UserError) return res.status(400).json({ error: err.message });
  if (err instanceof discord.DiscordError) return res.status(502).json({ error: `Discord: ${err.message}` });
  console.error(err);
  res.status(500).json({ error: 'Erro interno. Veja os logs do servidor.' });
});

function startWeb() {
  return new Promise((resolve) => {
    server.listen(config.port, () => {
      console.log(`🌐 Painel C.O.R.E rodando na porta ${config.port} — ${config.publicUrl}`);
      resolve();
    });
  });
}

module.exports = { startWeb };
