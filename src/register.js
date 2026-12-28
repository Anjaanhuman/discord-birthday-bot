import { REST, Routes } from 'discord.js';
import { command } from './commands.js';
import { operationalError } from './domain.js';
const { DISCORD_TOKEN, DISCORD_CLIENT_ID, DISCORD_GUILD_ID } = process.env;
if (!DISCORD_TOKEN || !/^\d+$/.test(DISCORD_CLIENT_ID ?? '') || !/^\d+$/.test(DISCORD_GUILD_ID ?? '')) {
  console.error('Set DISCORD_TOKEN, DISCORD_CLIENT_ID, and DISCORD_GUILD_ID in .env.'); process.exit(1);
}
try {
  // Upsert this command without deleting other application commands.
  await new REST({ version: '10' }).setToken(DISCORD_TOKEN)
    .post(Routes.applicationGuildCommands(DISCORD_CLIENT_ID, DISCORD_GUILD_ID), { body: command.toJSON() });
  console.log('Birthday command registered for the configured server.');
} catch (error) { operationalError('command_registration_failed', error); process.exitCode = 1; }
