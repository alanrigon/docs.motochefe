/**
 * MODELOS DO RECRUTAMENTO C.O.R.E
 * -------------------------------
 * Tudo aqui é o PADRÃO de cada novo concurso. Etapas e motivos também podem ser
 * ajustados pelo painel (⚙️ Motivos / Etapas) sem mexer no código.
 */

/**
 * Etapas do roteiro. "key" liga a etapa aos motivos de pontuação abaixo
 * (etapas com a mesma key compartilham os mesmos motivos).
 */
const stages = [
  { key: 'formacao',    time: '14:10', name: 'Formação e palavra inicial' },
  { key: 'padroes',     time: '14:20', name: 'Verificação de padrões' },
  { key: 'qra',         time: '15:00', name: 'QRA de bisonho (xerife)' },
  { key: 'taf',         time: '15:30', name: 'TAF · PCERJ → Cachoeira → Praia' },
  { key: 'pacificacao', time: '19:00', name: 'Pacificação · Favela' },
  { key: 'pacificacao', time: '',      name: 'Pacificação · QG 1' },
  { key: 'pacificacao', time: '',      name: 'Pacificação · QG 2' },
  { key: 'blindado',    time: '',      name: 'Banco Central · Blindados (grupos)' },
  { key: 'blindado',    time: '',      name: 'Paleto · Blindados e ação (grupos)' },
  { key: 'paraquedas',  time: '21:30', name: 'Paraquedas · Chiliad → TAF PMERJ' },
  { key: 'entrevista',  time: '22:00', name: 'Entrevista em call' },
];

/** Nomes amigáveis das keys (aparecem na tela de motivos). */
const stageKeys = {
  geral: 'Geral (qualquer etapa)',
  formacao: 'Formação',
  padroes: 'Padrões',
  qra: 'QRA / Xerife',
  taf: 'TAF',
  pacificacao: 'Pacificação',
  blindado: 'Blindados (grupos)',
  paraquedas: 'Paraquedas',
  entrevista: 'Entrevista',
};

/** Motivos padrão: [key, pontos, descrição]. key "geral" aparece em todas as etapas. */
const reasons = [
  // Gerais
  ['geral', -10, 'Desobedeceu ordem'],
  ['geral', -5, 'Falou sem permissão'],
  ['geral', -5, 'Conversa paralela'],
  ['geral', -20, 'Desrespeito a superior'],
  ['geral', -10, 'Atraso no retorno da pausa'],
  ['geral', 5, 'Iniciativa positiva'],

  // 14:10 Formação
  ['formacao', -5, 'Fora de forma / desalinhado'],
  ['formacao', -10, 'Atraso na formação'],
  ['formacao', -10, 'Não respondeu ao comando'],
  ['formacao', 5, 'Postura exemplar'],

  // 14:20 Padrões
  ['padroes', -5, 'Fardamento incompleto'],
  ['padroes', -10, 'Fardamento fora do padrão'],
  ['padroes', -5, 'Equipamento fora do padrão'],
  ['padroes', -5, 'Nome fora do padrão'],
  ['padroes', 5, 'Padrão impecável'],

  // 15:00 QRA de bisonho
  ['qra', -5, 'Não respondeu ao QRA'],
  ['qra', -10, 'Desrespeitou o xerife'],
  ['qra', -5, 'Xerife sem controle da turma'],
  ['qra', 5, 'Bom desempenho como xerife'],

  // 15:30 TAF
  ['taf', -10, 'Ficou para trás no percurso'],
  ['taf', -15, 'Desistiu de um trecho'],
  ['taf', -10, 'Perdeu o controle emocional'],
  ['taf', -10, 'Falhou no trabalho em equipe'],
  ['taf', -5, 'Apresentação incorreta aos Delegados/Cmds'],
  ['taf', 5, 'Ajudou um companheiro'],
  ['taf', 10, 'Destaque no TAF'],

  // 19:00 Pacificação (Favela / QG)
  ['pacificacao', -10, 'Desrespeitou a call do comandante'],
  ['pacificacao', -10, 'Erro de execução'],
  ['pacificacao', -15, 'Ação irresponsável / fogo amigo'],
  ['pacificacao', -5, 'Comunicação ruim na call'],
  ['pacificacao', -10, 'Comandante: perdeu o controle da ação'],
  ['pacificacao', 5, 'Boa execução'],
  ['pacificacao', 10, 'Comandante: comando exemplar'],

  // Banco Central / Paleto (avaliação por grupo)
  ['blindado', -10, 'Blindado mal posicionado'],
  ['blindado', -10, 'Grupo desorganizado'],
  ['blindado', -10, 'Erro na ação'],
  ['blindado', 5, 'Boa coordenação do grupo'],
  ['blindado', 10, 'Posicionamento perfeito'],

  // 21:30 Paraquedas
  ['paraquedas', -5, 'Atrasou o salto'],
  ['paraquedas', -10, 'Pousou fora da área'],
  ['paraquedas', -15, 'Morreu / caiu'],
  ['paraquedas', 5, 'Pouso preciso'],

  // 22:00 Entrevista
  ['entrevista', -10, 'Resposta inadequada'],
  ['entrevista', -5, 'Insegurança / postura ruim'],
  ['entrevista', 5, 'Boa resposta'],
  ['entrevista', 10, 'Entrevista de destaque'],
];

/** Motivos rápidos para o botão "Eliminar". */
const eliminationReasons = [
  'Recusou o termo',
  'Abandonou o recrutamento',
  'Desrespeito grave',
  'Quebra de sigilo',
  'Desconexão / AFK prolongado',
];

/**
 * MENSAGENS
 * Variáveis: {aprovados} {reprovados} {cargos} {concurso} {data} {total} {participantes} {instrutores}
 *            e nas DMs: {nome} {pontos} {minimo} {motivos}
 */
const messages = {
  // Mensagem de aprovação no canal de aprovados do Discord da C.O.R.E (Components V2)
  approval: {
    accentColor: 0xc9a227,
    title: '# 🦅 Bem-vindos à C.O.R.E',
    body:
      'É com orgulho que a **Polícia Civil do Estado do Rio de Janeiro** anuncia os aprovados no **{concurso}**.\n\n' +
      'Os policiais abaixo demonstraram disciplina, preparo e comprometimento durante todo o recrutamento ' +
      'e agora passam a integrar a {cargos}.',
    listTitle: '### 🎖️ Aprovados ({total})',
    footer: '-# Avaliado por: {instrutores} • {data}',
  },

  // Versão em texto para copiar e colar no Discord da Polícia (se ativado nas configurações)
  police:
    '# 🦅 Aprovados na C.O.R.E\n' +
    'A **Polícia Civil do Estado do Rio de Janeiro** parabeniza os aprovados no **{concurso}**:\n\n' +
    '{aprovados}\n\n' +
    '-# {data}',

  // DM para aprovados
  dmApproved:
    '## 🦅 Parabéns, {nome}!\n' +
    'Você foi **aprovado** no **{concurso}** com **{pontos} pontos**.\n' +
    'Seu novo cargo e apelido já foram aplicados. Bem-vindo à C.O.R.E!',

  // DM para reprovados / eliminados
  dmRejected:
    '## Resultado do {concurso}\n' +
    'Olá, {nome}. Infelizmente você **não foi aprovado** desta vez.\n' +
    '**Sua pontuação:** {pontos} pts (mínimo: {minimo} pts)\n\n' +
    '**Principais pontos de melhoria:**\n{motivos}\n\n' +
    '-# Continue se preparando. Novas oportunidades virão!',

  logAccentColor: 0x1f6feb,
};

module.exports = { stages, stageKeys, reasons, eliminationReasons, messages };
