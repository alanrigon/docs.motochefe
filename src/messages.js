/**
 * Montagem das mensagens (Components V2), textos para copiar, DMs e exportação CSV.
 */
const { messages: T } = require('./templates');
const { buildCoreNickname } = require('./nickname');

const COMPONENT = { TEXT: 10, THUMBNAIL: 11, SECTION: 9, SEPARATOR: 14, CONTAINER: 17 };
const FLAG_V2 = 1 << 15;
const V2_TEXT_PER_MESSAGE = 3800;
const V2_TEXT_PER_BLOCK = 3500;
const PASTE_LIMIT = 1900;

const fill = (text, vars) => String(text || '').replace(/\{(\w+)\}/g, (all, k) => (k in vars ? vars[k] : all));
const fmtDate = (ms) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short' }).format(ms);
const pts = (n) => `\`${n < 0 ? '-' : ''}${String(Math.abs(n)).padStart(3, '0')} pts\``;

function splitText(text, max = PASTE_LIMIT) {
  const out = [];
  let cur = '';
  for (let line of String(text).split('\n')) {
    while (line.length > max) {
      if (cur) { out.push(cur); cur = ''; }
      out.push(line.slice(0, max));
      line = line.slice(max);
    }
    if (cur && cur.length + line.length + 1 > max) { out.push(cur); cur = ''; }
    cur = cur ? `${cur}\n${line}` : line;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

const byPoints = (list) => [...list].sort(
  (a, b) => b.points - a.points || a.display_name.localeCompare(b.display_name, 'pt-BR', { numeric: true })
);

function groups(state) {
  const ps = state.participants;
  return {
    approved: byPoints(ps.filter((p) => p.decision === 'approved')),
    rejected: byPoints(ps.filter((p) => p.decision === 'rejected' && !p.eliminated_at)),
    eliminated: byPoints(ps.filter((p) => p.eliminated_at)),
  };
}

function instructorIds(state) {
  const ids = new Set([state.contest.created_by]);
  for (const e of state.events) if (!e.undone_by_name) ids.add(e.instructor_id);
  return [...ids];
}

/** Soma de pontos por etapa de cada participante: { [pid]: { [stageId|'none']: soma } } */
function stageTotals(state) {
  const out = {};
  for (const e of state.events) {
    if (e.undone_by_name) continue;
    const row = (out[e.participant_id] ||= {});
    const k = e.stage_id ?? 'none';
    row[k] = (row[k] || 0) + e.delta;
  }
  return out;
}

/** Principais motivos de perda de pontos de um participante. */
function topNegativeReasons(state, pid, n = 3) {
  const sum = new Map();
  for (const e of state.events) {
    if (e.participant_id !== pid || e.undone_by_name || e.delta >= 0) continue;
    sum.set(e.reason, (sum.get(e.reason) || 0) + e.delta);
  }
  return [...sum.entries()].sort((a, b) => a[1] - b[1]).slice(0, n);
}

/** Agrupa blocos em mensagens Components V2 respeitando o limite de texto. */
function packV2(blocks, accentColor, allowedMentions) {
  const expanded = [];
  for (const b of blocks) {
    if (b.text && b.text.length > V2_TEXT_PER_BLOCK) splitText(b.text, V2_TEXT_PER_BLOCK).forEach((t) => expanded.push({ text: t }));
    else expanded.push(b);
  }
  const payloads = [];
  let items = [];
  let len = 0;
  const flush = () => {
    while (items.length && items[items.length - 1].type === COMPONENT.SEPARATOR) items.pop();
    if (items.length) {
      payloads.push({
        flags: FLAG_V2,
        allowed_mentions: allowedMentions,
        components: [{ type: COMPONENT.CONTAINER, accent_color: accentColor, components: items }],
      });
    }
    items = [];
    len = 0;
  };
  for (const b of expanded) {
    if (b.sep) {
      if (items.length) items.push({ type: COMPONENT.SEPARATOR, divider: true, spacing: 1 });
      continue;
    }
    if (len + b.text.length > V2_TEXT_PER_MESSAGE || items.length >= 30) flush();
    if (b.thumb) {
      items.push({
        type: COMPONENT.SECTION,
        components: [{ type: COMPONENT.TEXT, content: b.text }],
        accessory: { type: COMPONENT.THUMBNAIL, media: { url: b.thumb } },
      });
    } else {
      items.push({ type: COMPONENT.TEXT, content: b.text });
    }
    len += b.text.length;
  }
  flush();
  return payloads;
}

/** Log de participantes para o canal de logs (não pinga ninguém). */
function buildLogPayloads(state, { publishedBy, at = Date.now(), guildIcon }) {
  const c = state.contest;
  const { approved, rejected, eliminated } = groups(state);
  const absent = state.participants.filter((p) => p.present === 0).length;
  const unix = Math.floor(at / 1000);
  const line = (p) => `${pts(p.points)} <@${p.user_id}> — ${p.display_name}`;
  return packV2([
    {
      text: `## 📋 Log de Recrutamento — C.O.R.E\n**Concurso:** ${c.name}\n**Início:** <t:${Math.floor(c.created_at / 1000)}:f>\n**Finalizado:** <t:${unix}:f>`,
      thumb: guildIcon || undefined,
    },
    { sep: true },
    {
      text:
        `**Pontuação inicial:** ${c.initial_points} pts  •  **Nota mínima:** ${c.min_points} pts\n` +
        `**Participantes:** ${state.participants.length}  •  ✅ **${approved.length}** aprovados  •  ❌ **${rejected.length}** reprovados  •  ⛔ **${eliminated.length}** eliminados` +
        (absent ? `  •  🚫 **${absent}** faltas` : '') +
        `\n**Instrutores:** ${instructorIds(state).map((id) => `<@${id}>`).join(', ')}`,
    },
    { sep: true },
    { text: `### ✅ Aprovados (${approved.length})\n` + (approved.map(line).join('\n') || '-# Nenhum.') },
    { sep: true },
    { text: `### ❌ Reprovados (${rejected.length})\n` + (rejected.map(line).join('\n') || '-# Nenhum.') },
    ...(eliminated.length ? [
      { sep: true },
      { text: `### ⛔ Eliminados (${eliminated.length})\n` + eliminated.map((p) => `<@${p.user_id}> — ${p.display_name}\n-# Motivo: ${p.eliminated_reason}`).join('\n') },
    ] : []),
    { sep: true },
    { text: `-# Finalizado por ${publishedBy} pelo Painel C.O.R.E` },
  ], T.logAccentColor, { parse: [] });
}

function messageVars(state, { roleIds = [], at = Date.now() } = {}) {
  const { approved, rejected, eliminated } = groups(state);
  return {
    aprovados: approved.map((p) => `> <@${p.user_id}>`).join('\n') || '> _Nenhum aprovado._',
    reprovados: [...rejected, ...eliminated].map((p) => `> <@${p.user_id}>`).join('\n') || '> _Nenhum._',
    cargos: roleIds.length ? roleIds.map((id) => `<@&${id}>`).join(', ') : '**C.O.R.E**',
    concurso: state.contest.name,
    data: fmtDate(at),
    total: String(approved.length),
    participantes: String(state.participants.length),
    instrutores: instructorIds(state).map((id) => `<@${id}>`).join(', '),
  };
}

/** Mensagem de parabéns no canal de aprovados (menciona aprovados e cargos). */
function buildApprovalPayloads(state, { roleIds = [], at } = {}) {
  const { approved } = groups(state);
  if (!approved.length) return [];
  const v = messageVars(state, { roleIds, at });
  const a = T.approval;
  return packV2([
    { text: fill(a.title, v) },
    { text: fill(a.body, v) },
    { sep: true },
    { text: fill(a.listTitle, v) + '\n' + v.aprovados },
    { sep: true },
    { text: fill(a.footer, v) },
  ].filter((b) => b.sep || b.text.trim()), a.accentColor, {
    users: approved.map((p) => p.user_id).slice(0, 100),
    roles: roleIds.slice(0, 100),
  });
}

/** Texto para copiar e colar no Discord da Polícia. */
function buildPoliceText(state, { at } = {}) {
  return splitText(fill(T.police, messageVars(state, { at })));
}

/** "[ INV 2ª ] Kleito | 190" -> "Kleito" */
const shortName = (n) => String(n).replace(/^\s*\[.*?\]\s*/, '').replace(/\s*\|.*$/, '').trim() || n;

function buildDM(kind, state, p) {
  const reasons = topNegativeReasons(state, p.id)
    .map(([r, s]) => `• ${r} (${s} pts)`).join('\n') || '• —';
  const motivos = p.eliminated_at ? `• Eliminado: ${p.eliminated_reason}` : reasons;
  const text = fill(kind === 'approved' ? T.dmApproved : T.dmRejected, {
    nome: shortName(p.display_name), concurso: state.contest.name, pontos: String(p.points),
    minimo: String(state.contest.min_points), motivos,
  });
  return {
    flags: FLAG_V2,
    allowed_mentions: { parse: [] },
    components: [{
      type: COMPONENT.CONTAINER,
      accent_color: kind === 'approved' ? T.approval.accentColor : 0x6b7280,
      components: [{ type: COMPONENT.TEXT, content: text.slice(0, 3900) }],
    }],
  };
}

/** Planilha CSV (abre direto no Excel / Google Sheets). */
function buildCSV(state) {
  const totals = stageTotals(state);
  const groupName = new Map(state.groups.map((g) => [g.id, g.name]));
  const notes = new Map();
  for (const n of [...state.notes].reverse()) {
    const arr = notes.get(n.participant_id) || [];
    arr.push(`${n.author_name}: ${n.text}`);
    notes.set(n.participant_id, arr);
  }
  const decision = (p) => (p.eliminated_at ? 'Eliminado' : { approved: 'Aprovado', rejected: 'Reprovado' }[p.decision] || 'Pendente');
  const head = ['Participante', 'ID Discord', 'Usuário', 'Presença', 'Termo', 'Grupo',
    ...state.stages.map((s) => s.name), 'Pontuação final', 'Resultado', 'Motivo eliminação', 'Novo apelido', 'Observações'];
  const rows = byPoints(state.participants).map((p) => [
    p.display_name, p.user_id, p.username || '',
    p.present === 1 ? 'Presente' : p.present === 0 ? 'Faltou' : '',
    p.term_signed ? 'Sim' : 'Não',
    groupName.get(p.group_id) || '',
    ...state.stages.map((s) => totals[p.id]?.[s.id] ?? 0),
    p.points, decision(p), p.eliminated_reason || '',
    p.decision === 'approved' ? buildCoreNickname(p.display_name).nickname || '' : '',
    (notes.get(p.id) || []).join(' | '),
  ]);
  const cell = (v) => {
    const s = String(v ?? '');
    return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + [head, ...rows].map((r) => r.map(cell).join(';')).join('\r\n');
}

module.exports = {
  buildLogPayloads, buildApprovalPayloads, buildPoliceText, buildDM, buildCSV,
  stageTotals, topNegativeReasons, splitText, fill,
};
