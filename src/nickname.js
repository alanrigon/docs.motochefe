/**
 * Novo apelido do aprovado: mantém o nome exatamente como está no Discord
 * e só adiciona "CORE" depois da patente, dentro dos colchetes.
 *
 *   "[ INV 2ª ] Kleito | 190"  ->  "[ INV 2ª CORE ] Kleito | 190"
 *   "[INV 2ª] Kleito | 190"    ->  "[INV 2ª CORE] Kleito | 190"
 *
 * Retorna { nickname, warning }. nickname = null quando não dá para converter.
 */
const MAX_LEN = 32; // limite do Discord para apelidos

const PATTERN = /^(\s*)\[(\s*)(.+?)(\s*)\](.*)$/su;

const chars = (str) => Array.from(str);

function buildCoreNickname(current, { tag = 'CORE' } = {}) {
  if (!current || !current.trim()) return { nickname: null, warning: 'Sem apelido cadastrado.' };

  const match = current.match(PATTERN);
  if (!match) {
    return { nickname: null, warning: `Apelido sem patente entre [ ]: ${current}` };
  }

  const [, lead, padL, rank, padR, rest] = match;
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`(^|\\s)${escaped}$`, 'i').test(rank)) {
    return { nickname: current.trim(), warning: `Já tem ${tag} na patente.` };
  }

  const head = `${lead}[${padL}${rank} ${tag}${padR}]`.trimStart();
  let nickname = `${head}${rest}`;
  if (chars(nickname).length <= MAX_LEN) return { nickname, warning: null };

  // Passou de 32 caracteres: encurta só o nome (antes do último "|"), mantendo o ID.
  const pipe = rest.lastIndexOf('|');
  const namePart = pipe >= 0 ? rest.slice(0, pipe) : rest;
  const idPart = pipe >= 0 ? rest.slice(pipe) : '';
  const room = MAX_LEN - chars(head).length - chars(idPart).length - (idPart ? 1 : 0);
  // tenta tirar palavras do fim do nome ("Pedro Henrique Albuquerque" -> "Pedro Henrique")
  let words = namePart.trim().split(/\s+/);
  while (words.length > 1 && chars(' ' + words.join(' ')).length > room) words = words.slice(0, -1);
  let shortName = words.join(' ');
  if (chars(' ' + shortName).length > room) shortName = chars(shortName).slice(0, Math.max(0, room - 1)).join('');
  if (chars(shortName.trim()).length < 2) {
    return { nickname: null, warning: 'O novo apelido passa de 32 caracteres (limite do Discord).' };
  }
  nickname = `${head} ${shortName}${idPart ? ' ' + idPart : ''}`;
  return { nickname, warning: `Nome encurtado para caber no limite de 32 caracteres do Discord.` };
}

module.exports = { buildCoreNickname, MAX_LEN };
