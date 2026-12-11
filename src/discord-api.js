/**
 * Acesso ao Discord usando o TOKEN do bot da C.O.R.E apenas via REST.
 * O painel NÃO conecta o bot (gateway): o bot continua rodando normalmente na HostMine.
 *
 * Permissões que o bot precisa no servidor: Ver canais, Enviar mensagens, Gerenciar cargos,
 * Gerenciar apelidos (e Expulsar membros, só se ativar essa opção).
 * No Developer Portal: ativar "Server Members Intent" (necessário para listar membros).
 */
const { config } = require('./config');

const API = 'https://discord.com/api/v10';

class DiscordError extends Error {
  constructor(status, body) {
    const code = body?.code;
    const friendly = {
      50013: 'o bot não tem permissão (confira as permissões e se o cargo do bot está acima dos outros)',
      50007: 'a pessoa não aceita mensagens diretas',
      10007: 'membro não está no servidor',
      10011: 'cargo não encontrado',
      10003: 'canal não encontrado',
      50001: 'o bot não tem acesso a esse canal',
    }[code];
    super(friendly || body?.message || `Discord respondeu ${status}`);
    this.status = status;
    this.code = code;
  }
}

async function request(method, route, { body, reason, query } = {}) {
  const url = new URL(API + route);
  for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, v);
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bot ${config.botToken}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(reason ? { 'X-Audit-Log-Reason': encodeURIComponent(reason).slice(0, 500) } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429) {
      const data = await res.json().catch(() => ({}));
      await new Promise((r) => setTimeout(r, Math.min(Number(data.retry_after || 1), 10) * 1000 + 100));
      continue;
    }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new DiscordError(res.status, data);
    return data;
  }
  throw new Error('Discord: muitas tentativas (limite de requisições).');
}

// ---------- Utilidades ----------
function avatarUrl(user, member) {
  if (member?.avatar) {
    return `https://cdn.discordapp.com/guilds/${config.guildId}/users/${user.id}/avatars/${member.avatar}.png?size=64`;
  }
  if (user.avatar) return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=64`;
  const index = Number((BigInt(user.id) >> 22n) % 6n);
  return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

function memberInfo(m) {
  return {
    id: m.user.id,
    displayName: m.nick || m.user.global_name || m.user.username,
    nick: m.nick || null,
    username: m.user.username,
    avatar: avatarUrl(m.user, m),
    roles: m.roles || [],
    bot: Boolean(m.user.bot),
  };
}

// ---------- Caches ----------
const memberCache = new Map(); // userId -> { data, at }
let allMembers = { data: null, at: 0, loading: null };
let meta = { data: null, at: 0 };
let botUser = null;

async function getBotUser() {
  if (!botUser) botUser = await request('GET', '/users/@me');
  return botUser;
}

/** Membro do servidor (com cache de 60s). Retorna null se não estiver no servidor. */
async function getMember(userId, { fresh = false } = {}) {
  const hit = memberCache.get(userId);
  if (!fresh && hit && Date.now() - hit.at < 60_000) return hit.data;
  let data = null;
  try {
    data = memberInfo(await request('GET', `/guilds/${config.guildId}/members/${userId}`));
  } catch (err) {
    if (err.code !== 10007 && err.status !== 404) throw err;
  }
  memberCache.set(userId, { data, at: Date.now() });
  return data;
}

/** Todos os membros do servidor (paginado, cache de 60s). */
async function listMembers({ fresh = false } = {}) {
  if (!fresh && allMembers.data && Date.now() - allMembers.at < 60_000) return allMembers.data;
  if (allMembers.loading) return allMembers.loading;
  allMembers.loading = (async () => {
    const out = [];
    let after = '0';
    for (;;) {
      const page = await request('GET', `/guilds/${config.guildId}/members`, { query: { limit: '1000', after } });
      for (const m of page) out.push(memberInfo(m));
      if (page.length < 1000) break;
      after = page[page.length - 1].user.id;
    }
    allMembers = { data: out, at: Date.now(), loading: null };
    for (const m of out) memberCache.set(m.id, { data: m, at: Date.now() });
    return out;
  })().catch((err) => {
    allMembers.loading = null;
    throw err;
  });
  return allMembers.loading;
}

/** Nome do servidor, ícone, cargos e canais (para a tela de configurações). */
async function getGuildMeta({ fresh = false } = {}) {
  if (!fresh && meta.data && Date.now() - meta.at < 5 * 60_000) return meta.data;
  const [guild, roles, channels] = await Promise.all([
    request('GET', `/guilds/${config.guildId}`),
    request('GET', `/guilds/${config.guildId}/roles`),
    request('GET', `/guilds/${config.guildId}/channels`),
  ]);
  const data = {
    id: guild.id,
    name: guild.name,
    ownerId: guild.owner_id,
    icon: guild.icon ? `https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.png?size=256` : null,
    roles: roles
      .filter((r) => r.id !== guild.id && !r.managed)
      .sort((a, b) => b.position - a.position)
      .map((r) => ({ id: r.id, name: r.name, color: r.color, position: r.position })),
    allRoles: roles.map((r) => ({ id: r.id, position: r.position })),
    channels: channels
      .filter((c) => c.type === 0 || c.type === 5)
      .sort((a, b) => a.position - b.position)
      .map((c) => ({ id: c.id, name: c.name })),
  };
  meta = { data, at: Date.now() };
  return data;
}

// ---------- Ações ----------
const addRole = (userId, roleId, reason) =>
  request('PUT', `/guilds/${config.guildId}/members/${userId}/roles/${roleId}`, { reason });

const removeRole = (userId, roleId, reason) =>
  request('DELETE', `/guilds/${config.guildId}/members/${userId}/roles/${roleId}`, { reason });

const setNickname = (userId, nick, reason) =>
  request('PATCH', `/guilds/${config.guildId}/members/${userId}`, { body: { nick }, reason });

const kick = (userId, reason) => request('DELETE', `/guilds/${config.guildId}/members/${userId}`, { reason });

const sendMessage = (channelId, payload) => request('POST', `/channels/${channelId}/messages`, { body: payload });

const editMessage = (channelId, messageId, payload) =>
  request('PATCH', `/channels/${channelId}/messages/${messageId}`, { body: payload });

async function sendDM(userId, payload) {
  const ch = await request('POST', '/users/@me/channels', { body: { recipient_id: userId } });
  return sendMessage(ch.id, payload);
}

/** Posição do cargo mais alto do bot (para conferir hierarquia antes de aplicar). */
async function getBotTopRolePosition() {
  const me = await getBotUser();
  const [member, m] = await Promise.all([getMember(me.id, { fresh: true }), getGuildMeta({ fresh: true })]);
  const pos = new Map(m.allRoles.map((r) => [r.id, r.position]));
  return Math.max(0, ...(member?.roles || []).map((id) => pos.get(id) ?? 0));
}

function invalidate(userId) {
  if (userId) memberCache.delete(userId);
  allMembers.at = 0;
}

module.exports = {
  DiscordError, request, getMember, listMembers, getGuildMeta, getBotUser, getBotTopRolePosition,
  addRole, removeRole, setNickname, kick, sendMessage, editMessage, sendDM, invalidate, avatarUrl,
};
