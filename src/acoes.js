/**
 * Metas semanais do C.O.R.E: lê o canal (no Discord CORE) onde o bot da Polícia
 * repassa os relatórios de ações por webhook, interpreta cada relatório e monta o ranking.
 *
 * Formato que o repasse envia (ver repasse-relatorios/repasse-core.js):
 *   embed.description = texto do relatório (menções já trocadas por «Apelido»)
 *   embed.timestamp   = data original do relatório
 *   embed.author.name = quem postou
 *   embed.footer.text = "relatorio:<id original>:<novo|editado|historico>"
 *   conteúdo "relatorio:<id>:apagado" = relatório apagado na Polícia
 */
const db = require('./db');
const discord = require('./discord-api');

const TZ = 'America/Sao_Paulo';
const DISCORD_EPOCH = 1420070400000n;
const snowflakeAt = (ms) => String((BigInt(Math.max(0, Math.floor(ms))) - DISCORD_EPOCH) << 22n);
const msOf = (snowflake) => Number((BigInt(snowflake) >> 22n) + DISCORD_EPOCH);
const MAX_PAGES = 60;
const CACHE_MS = 30000;

// ---------------- semana (horário de Brasília) ----------------
function spOffsetMs(ms) {
  // diferença entre UTC e São Paulo naquele instante (sem horário de verão hoje = -3h, mas calcula pelo Intl)
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(ms).reduce((o, p) => ((o[p.type] = p.value), o), {});
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Início (ms) da semana que contém `ms`, começando no dia `startDay` (0=domingo … 6=sábado), 00:00 de Brasília. */
function weekStart(ms, startDay) {
  const local = new Date(ms + spOffsetMs(ms));
  const back = (local.getUTCDay() - startDay + 7) % 7;
  const d = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - back);
  return d - spOffsetMs(d);
}

function weekRange(refMs, startDay) {
  const start = weekStart(refMs, startDay);
  const end = weekStart(start + 8 * 86400000, startDay); // próxima semana (lida com mudança de fuso)
  return { start, end };
}

// ---------------- leitura do canal ----------------
let cache = { key: '', at: 0, data: null, blank: 0 };

/** Lê as mensagens do webhook desde `sinceMs` (inclusive alguns dias antes para pegar edições). */
async function fetchWebhookMessages(channelId, sinceMs) {
  const out = [];
  let before;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = { limit: '100' };
    if (before) query.before = before;
    const batch = await discord.request('GET', `/channels/${channelId}/messages`, { query });
    if (!batch?.length) break;
    out.push(...batch);
    before = batch[batch.length - 1].id;
    if (msOf(before) < sinceMs) break;
  }
  return out.filter((m) => m.webhook_id);
}

/** Mensagens de webhook que chegaram sem texto nenhum = bot sem "Message Content Intent". */
const blankCount = (msgs) => msgs.filter((m) => !m.content && !(m.embeds || []).length && !(m.components || []).length).length;

const ID_RE = /relatorio:(\d{15,22}):(novo|editado|historico|apagado)/i;

/** Junta as cópias: fica a versão mais nova de cada relatório e some com os apagados. */
function collectReports(messages) {
  const byId = new Map();
  // da mais antiga para a mais nova
  for (const m of [...messages].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))) {
    const e = m.embeds?.[0];
    const tag = (e?.footer?.text || m.content || '').match(ID_RE);
    if (!tag) continue;
    const [, rid, kind] = tag;
    if (kind.toLowerCase() === 'apagado') { byId.set(rid, { id: rid, deleted: true }); continue; }
    if (!e?.description) continue;
    const prev = byId.get(rid);
    const postedAt = e.timestamp ? Date.parse(e.timestamp) : msOf(rid);
    byId.set(rid, {
      id: rid,
      postedAt,
      at: detectDate(e.description) ?? postedAt, // vale a Data/Horário da ação escritos no relatório
      author: e.author?.name || '',
      text: e.description,
      edited: Boolean(prev) || kind.toLowerCase() === 'editado',
      copyId: m.id,
    });
  }
  return [...byId.values()].filter((r) => !r.deleted);
}

// ---------------- interpretação do texto ----------------
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const CMD_RE = /\b(cmd|comando|comandante|respons[aá]vel)\b\s*(d[aeo]s?\s+|pela\s+|pelo\s+)?\b(a[cç][aã]o|a[cç]oes|a[cç]ões)\b/i;
const RESULT_LINE_RE = /\b(resultado|status|situa[cç][aã]o|desfecho|final)\b/i;
const WIN_RE = /\b(ganh\w*|vit[oó]ria|venc\w*|sucesso|win|positiv[ao])\b|✅|🏆/i;
const LOSS_RE = /\b(perd\w*|derrota|fracass\w*|loss|lose|negativ[ao]|falh[ao]u?)\b|❌/i;
const NICK_RE = /\[[^\]\n]{1,30}\][^\n\[«»,;:]{1,40}?\|\s*\d{1,7}/g;
const MENTION_RE = /«([^»\n]{1,60})»/g;

function personKey(name) {
  const id = String(name).match(/\|\s*(\d{1,7})\s*$/);
  if (id) return `id:${id[1]}`;
  return `n:${norm(name).replace(/\[.*?\]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()}`;
}
const hasCore = (name) => /\bC\.?O\.?R\.?E\b/i.test(String(name));
const shortName = (n) => String(n).replace(/^\s*\[.*?\]\s*/, '').replace(/\s*\|.*$/, '').trim() || String(n).trim();

function namesIn(text) {
  const found = [];
  for (const m of text.matchAll(MENTION_RE)) found.push(m[1].trim());
  for (const m of text.replace(MENTION_RE, ' ').matchAll(NICK_RE)) found.push(m[0].trim());
  return found.filter((n) => n && !/^cargo$/i.test(n));
}

const ENEMY = '(bandid|criminos|fac[cç]?|org|ladr|meliant|marginal)\\w*';
const WIN_ENEMY_RE = new RegExp(`(vit[oó]ria|ganh\\w*|venc\\w*)\\s+(d[aoe]s?\\s+)?${ENEMY}`, 'i');
const LOSS_ENEMY_RE = new RegExp(`(derrota|perd\\w*)\\s+(d[aoe]s?\\s+)?${ENEMY}`, 'i');
const CANCEL_RE = /\bcancelad[ao]s?\b|\bcancelou\b|\babortad[ao]\b/i;

function classify(t) {
  if (CANCEL_RE.test(t)) return 'cancelled';
  if (WIN_ENEMY_RE.test(t)) return 'lost';   // "vitória dos bandidos"
  if (LOSS_ENEMY_RE.test(t)) return 'won';   // "derrota dos bandidos"
  const w = WIN_RE.test(t);
  const l = LOSS_RE.test(t);
  if (w && !l) return 'won';
  if (l && !w) return 'lost';
  return null;
}

function detectResult(text) {
  const lines = text.split('\n');
  for (const line of lines) {
    if (RESULT_LINE_RE.test(line)) {
      const r = classify(line);
      if (r) return r;
    }
  }
  // título "Relatório — Nióbio · Cancelada"
  if (CANCEL_RE.test(lines.slice(0, 2).join(' '))) return 'cancelled';
  return 'unknown';
}

/** Data/Horário da ação escritos no relatório (horário de Brasília). */
function detectDate(text) {
  const d = text.match(/\bdata\b\W*\s*(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/i);
  if (!d) return null;
  const h = text.match(/\bhor[aá]rio\b\W*\s*(\d{1,2})[:h](\d{2})?/i);
  let year = d[3] ? Number(d[3]) : new Date().getFullYear();
  if (year < 100) year += 2000;
  const [day, month] = [Number(d[1]), Number(d[2])];
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const hour = h ? Math.min(23, Number(h[1])) : 12;
  const min = h && h[2] ? Math.min(59, Number(h[2])) : 0;
  const guess = Date.UTC(year, month - 1, day, hour, min);
  return guess - spOffsetMs(guess);
}

const clean = (l) => String(l).replace(/[*_`>#]/g, '').trim();

/** Interpreta um relatório: título, data, resultado, comandante(s) e participantes. */
function parseReport(text) {
  const lines = String(text).split('\n').map(clean);
  const commanders = new Set();
  let cmdSection = false;
  for (const line of lines) {
    const names = namesIn(line);
    if (CMD_RE.test(line)) {
      names.forEach((n) => commanders.add(personKey(n)));
      // "Responsável pela ação" sozinho = cabeçalho; os nomes vêm nas linhas de baixo
      cmdSection = names.length === 0;
      continue;
    }
    if (!line || line === ',') continue;
    if (!names.length) { cmdSection = false; continue; } // outro cabeçalho (ex.: "C.O.R.E.")
    if (cmdSection) names.forEach((n) => commanders.add(personKey(n)));
  }
  const people = new Map();
  for (const n of namesIn(text)) {
    const key = personKey(n);
    if (!people.has(key)) people.set(key, { key, name: n, core: hasCore(n), cmd: commanders.has(key) });
    else if (hasCore(n)) Object.assign(people.get(key), { name: n, core: true });
  }
  const head = lines.find((l) => l && l !== ',') || '';
  let title = '';
  const t1 = head.match(/relat[oó]rio[^—–\-:]*[—–\-:]\s*(.+)$/i);
  if (t1) title = t1[1];
  else {
    const tl = lines.find((l) => /^\W*(a[cç][aã]o|local|alvo|ocorr[eê]ncia)\W*\s*[:\-–]/i.test(l) && !CMD_RE.test(l));
    if (tl) title = tl.replace(/^[^:\-–]*[:\-–]\s*/, '');
  }
  title = title.replace(/\s*[·•|]\s*(cancelad[ao]|ganha|perdida)\s*$/i, '').trim().slice(0, 60);
  return { title, actionAt: detectDate(text), result: detectResult(text), people: [...people.values()] };
}

// ---------------- cálculo ----------------
function computeWeek(reports, overrides, { onlyCore = true } = {}) {
  const ov = new Map(overrides.map((o) => [o.report_id, o]));
  const stats = new Map();
  let won = 0; let lost = 0; let unknown = 0; let ignored = 0; let cancelled = 0;
  const list = reports.map((r) => {
    const parsed = parseReport(r.text);
    const o = ov.get(r.id);
    const result = o?.result || parsed.result;
    // ação cancelada não conta, a não ser que o Comando marque como ganha/perdida
    const isIgnored = Boolean(o?.ignored) || result === 'cancelled';
    if (o?.ignored) ignored++;
    else if (result === 'cancelled') cancelled++;
    else if (result === 'won') won++;
    else if (result === 'lost') lost++;
    else unknown++;
    if (!isIgnored) {
      for (const p of parsed.people) {
        if (onlyCore && !p.core) continue;
        const weight = p.cmd && p.core ? 2 : 1;
        const s = stats.get(p.key) || { key: p.key, name: p.name, short: shortName(p.name), core: p.core, total: 0, actions: 0, asCmd: 0, won: 0, lost: 0, unknown: 0 };
        if (p.core && !s.core) Object.assign(s, { name: p.name, short: shortName(p.name), core: true });
        s.total += weight;
        s.actions += 1;
        if (p.cmd) s.asCmd += 1;
        if (result === 'won') s.won += weight;
        else if (result === 'lost') s.lost += weight;
        else s.unknown += weight;
        stats.set(p.key, s);
      }
    }
    return { ...r, parsed, result, autoResult: parsed.result, ignored: Boolean(o?.ignored), overridden: Boolean(o?.result) };
  });
  const people = [...stats.values()];
  const byName = (a, b) => a.short.localeCompare(b.short, 'pt-BR');
  return {
    reports: list.sort((a, b) => b.at - a.at),
    totals: { reports: list.length, won, lost, unknown, ignored, cancelled },
    rankingTotal: [...people].sort((a, b) => b.total - a.total || b.won - a.won || byName(a, b)),
    rankingWon: [...people].sort((a, b) => b.won - a.won || b.total - a.total || byName(a, b)),
  };
}

async function weekReport({ ref = Date.now(), fresh = false, onlyCore = true } = {}) {
  const s = db.getSettings();
  if (!s.acoesChannelId) throw new db.UserError('Escolha o canal dos relatórios de ações em ⚙️ Configurações.');
  const startDay = Number(s.acoesWeekStart ?? 1);
  const { start, end } = weekRange(ref, startDay);
  const key = `${s.acoesChannelId}:${start}`;
  let reports;
  let blank = 0;
  if (!fresh && cache.key === key && Date.now() - cache.at < CACHE_MS) {
    reports = cache.data;
    blank = cache.blank;
  } else {
    // cópias postadas desde o início da semana (relatório sempre sai depois da ação) + folga
    const msgs = await fetchWebhookMessages(s.acoesChannelId, start - 1 * 86400000);
    blank = blankCount(msgs);
    reports = collectReports(msgs).filter((r) => r.at >= start && r.at < end);
    cache = { key, at: Date.now(), data: reports, blank };
  }
  const result = computeWeek(reports, db.getAcaoOverrides(reports.map((r) => r.id)), { onlyCore });
  const warning = blank
    ? `${blank} mensagem(ns) do webhook chegaram sem conteúdo para o BOT CORE. Ligue "Message Content Intent" em discord.com/developers › seu app › Bot › Privileged Gateway Intents e clique em Atualizar.`
    : null;
  return { start, end, startDay, onlyCore, warning, ...result };
}

const clearCache = () => { cache = { key: '', at: 0, data: null, blank: 0 }; };

function buildCSV(week) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['Posição', 'Policial', 'Ações (com peso)', 'Participações', 'Como CMD', 'Ganhas', 'Perdidas', 'Sem resultado']];
  week.rankingTotal.forEach((p, i) => rows.push([i + 1, p.name, p.total, p.actions, p.asCmd, p.won, p.lost, p.unknown]));
  return '﻿' + rows.map((r) => r.map(q).join(';')).join('\r\n');
}

module.exports = {
  weekReport, weekRange, weekStart, parseReport, collectReports, computeWeek, clearCache, buildCSV, snowflakeAt, msOf,
};
