/**
 * Ranking ao vivo: uma mensagem no canal configurado que o bot vai editando
 * enquanto o concurso acontece (no máximo uma edição a cada ~15 s).
 */
const db = require('./db');
const discord = require('./discord-api');

const FLAG_V2 = 1 << 15;
const THROTTLE_MS = Number(process.env.RANKING_THROTTLE_MS || 15000);
const MAX_TEXT = 3600;

const timers = new Map();   // cid -> timeout
const running = new Map();  // cid -> promise
const lastSent = new Map(); // cid -> json do último payload (evita editar sem mudança)

const esc = (t) => String(t || '').replace(/([*_`~|\\>#])/g, '\\$1');
const shortName = (n) => String(n).replace(/^\s*\[.*?\]\s*/, '').replace(/\s*\|.*$/, '').trim() || n;
const pts = (n) => `\`${n < 0 ? '-' : ''}${String(Math.abs(n)).padStart(3, '0')}\``;
const MEDAL = ['🥇', '🥈', '🥉'];

const STATUS = {
  active: { label: '🔴 **AO VIVO**', color: 0xd4af37 },
  finished: { label: '⏸️ **ENCERRADO** · aguardando decisão do Comando', color: 0x8a8a8a },
  applying: { label: '⏳ **Aplicando resultado no Discord…**', color: 0x8a8a8a },
  published: { label: '✅ **FINALIZADO** · resultado publicado', color: 0x2ecc71 },
};

function fitLines(lines, budget) {
  const out = [];
  let len = 0;
  for (let i = 0; i < lines.length; i++) {
    if (len + lines[i].length + 1 > budget) {
      out.push(`-# …e mais ${lines.length - i}`);
      break;
    }
    out.push(lines[i]);
    len += lines[i].length + 1;
  }
  return out.join('\n');
}

function buildRankingPayload(state, now = Date.now()) {
  const c = state.contest;
  const st = STATUS[c.status] || STATUS.active;
  const stage = state.stages.find((s) => s.id === c.current_stage_id);
  const groupName = new Map(state.groups.map((g) => [g.id, g.name]));
  const ps = state.participants;
  const sort = (a, b) => b.points - a.points || a.display_name.localeCompare(b.display_name, 'pt-BR', { numeric: true });

  const ranked = ps.filter((p) => !p.eliminated_at && p.present !== 0).sort(sort);
  const absent = ps.filter((p) => !p.eliminated_at && p.present === 0).sort(sort);
  const elim = ps.filter((p) => p.eliminated_at).sort(sort);
  const above = ranked.filter((p) => p.points >= c.min_points).length;

  const header = [
    `## 🏆 Ranking ao vivo · ${esc(c.name)}`,
    st.label + (c.status === 'active' && stage ? ` · Etapa: **${esc(stage.name)}**` : ''),
    `Mínimo **${c.min_points} pts** · ✅ ${above} acima · ❌ ${ranked.length - above} abaixo` +
      (elim.length ? ` · ☠️ ${elim.length} eliminado(s)` : '') + (absent.length ? ` · 🚫 ${absent.length} falta(s)` : ''),
  ].join('\n');

  const lines = ranked.map((p, i) => {
    const pos = MEDAL[i] || `\`${String(i + 1).padStart(2, '0')}\``;
    const ok = p.points >= c.min_points ? '✅' : '❌';
    const g = p.group_id && groupName.get(p.group_id) ? ` · ${esc(groupName.get(p.group_id))}` : '';
    return `${pos} ${ok} ${pts(p.points)} **${esc(shortName(p.display_name))}**${g}`;
  });
  const extra = [];
  if (absent.length) extra.push(`🚫 **Faltaram:** ${absent.map((p) => esc(shortName(p.display_name))).join(', ')}`);
  if (elim.length) {
    extra.push('☠️ **Eliminados:**', ...elim.map((p) => `-# ${esc(shortName(p.display_name))} · ${pts(p.points)}${p.eliminated_reason ? ` · ${esc(p.eliminated_reason)}` : ''}`));
  }
  const extraText = fitLines(extra, 900);
  const list = ranked.length ? fitLines(lines, MAX_TEXT - header.length - extraText.length - 200) : '-# Ninguém pontuado ainda.';

  const items = [
    { type: 10, content: header },
    { type: 14, divider: true, spacing: 1 },
    { type: 10, content: list },
  ];
  if (extraText) items.push({ type: 14, divider: true, spacing: 1 }, { type: 10, content: extraText });
  items.push({ type: 10, content: `-# Atualizado <t:${Math.floor(now / 1000)}:R>${c.status === 'active' ? ' · atualiza sozinho durante o concurso' : ''}` });

  return {
    flags: FLAG_V2,
    allowed_mentions: { parse: [] },
    components: [{ type: 17, accent_color: st.color, components: items }],
  };
}

async function update(cid) {
  const s = db.getSettings();
  const channelId = s.rankingChannelId;
  if (!channelId) return;
  let state;
  try { state = db.getContestState(cid); } catch { return; } // concurso apagado
  const c = state.contest;
  if (c.status === 'applying') return;
  // concurso já publicado e sem mensagem de ranking: não cria uma nova
  if (c.status === 'published' && !c.ranking_message_id) return;

  const payload = buildRankingPayload(state);
  const key = JSON.stringify({ ...payload, components: payload.components.map((x) => ({ ...x, components: x.components.slice(0, -1) })) });
  const sameChannel = c.ranking_channel_id === channelId && c.ranking_message_id;
  if (sameChannel && lastSent.get(cid) === key) return;

  if (sameChannel) {
    try {
      await discord.editMessage(channelId, c.ranking_message_id, payload);
      lastSent.set(cid, key);
      return;
    } catch (err) {
      if (err.status !== 404) throw err; // mensagem apagada → posta outra
    }
  }
  if (c.status === 'published') return;
  const m = await discord.sendMessage(channelId, payload);
  db.setRankingMessage(cid, channelId, m.id);
  lastSent.set(cid, key);
}

function run(cid) {
  if (running.has(cid)) {
    // já está enviando: agenda mais uma rodada depois
    schedule(cid);
    return;
  }
  const p = update(cid)
    .catch((err) => console.error(`Ranking ao vivo (concurso ${cid}):`, err.message))
    .finally(() => running.delete(cid));
  running.set(cid, p);
}

/** Pede uma atualização. Várias mudanças em sequência viram uma única edição. */
function schedule(cid, { now = false } = {}) {
  if (!db.getSettings().rankingChannelId) return;
  if (now) {
    clearTimeout(timers.get(cid));
    timers.delete(cid);
    run(cid);
    return;
  }
  if (timers.has(cid)) return;
  timers.set(cid, setTimeout(() => { timers.delete(cid); run(cid); }, THROTTLE_MS));
}

module.exports = { schedule, buildRankingPayload, update, _timers: timers };
