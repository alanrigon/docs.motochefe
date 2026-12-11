const { validateConfig } = require('./config');

validateConfig();

const discord = require('./discord-api');
const { startDailyBackups } = require('./backup');
const { startWeb } = require('./web');

(async () => {
  try {
    const me = await discord.getBotUser();
    const guild = await discord.getGuildMeta();
    console.log(`🤖 Token do bot ok: ${me.username} · servidor: ${guild.name}`);
  } catch (err) {
    console.error('⚠️  Não consegui falar com o Discord usando o BOT_TOKEN/GUILD_ID:', err.message);
  }
  startDailyBackups();
  await startWeb();
})().catch((err) => {
  console.error('❌ Falha ao iniciar:', err);
  process.exit(1);
});

process.on('unhandledRejection', (err) => console.error('Promise rejeitada:', err));
