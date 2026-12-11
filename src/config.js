require('dotenv').config();

const list = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);

const config = {
  // Login com Discord (OAuth2 da aplicação do bot)
  clientId: process.env.DISCORD_CLIENT_ID,
  clientSecret: process.env.DISCORD_CLIENT_SECRET,

  // Token do bot da C.O.R.E — usado só para chamadas diretas (REST). O bot continua rodando na HostMine.
  botToken: process.env.BOT_TOKEN,
  guildId: process.env.GUILD_ID,

  // Administradores fixos (seu ID). Os cargos de Comando/Subcomando são escolhidos no painel.
  adminUserIds: list(process.env.ADMIN_USER_IDS),

  port: Number(process.env.PORT) || 3000,
  publicUrl: (process.env.PUBLIC_URL || 'http://localhost:3000').replace(/\/+$/, ''),
  sessionSecret: process.env.SESSION_SECRET || 'dev-secret',

  dbPath: process.env.DB_PATH || './data/core.db',
  backupDays: Number(process.env.BACKUP_KEEP_DAYS) || 14,
  defaultInitialPoints: Number(process.env.DEFAULT_INITIAL_POINTS) || 100,
  defaultMinPoints: Number(process.env.DEFAULT_MIN_POINTS ?? 60),
  coreTag: process.env.CORE_TAG || 'CORE',
};

function validateConfig() {
  const need = {
    DISCORD_CLIENT_ID: config.clientId,
    DISCORD_CLIENT_SECRET: config.clientSecret,
    BOT_TOKEN: config.botToken,
    GUILD_ID: config.guildId,
    ADMIN_USER_IDS: config.adminUserIds.length,
  };
  const missing = Object.entries(need).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) {
    console.error('❌ Variáveis de ambiente faltando: ' + missing.join(', '));
    process.exit(1);
  }
  if (config.sessionSecret === 'dev-secret' || config.sessionSecret.startsWith('troque')) {
    console.warn('⚠️  SESSION_SECRET está com o valor padrão. Troque por um texto aleatório.');
  }
}

module.exports = { config, validateConfig };
