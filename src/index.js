import { Client, Events, GatewayIntentBits } from 'discord.js';
import { resolve } from 'node:path';
import { openSync, readFileSync, writeFileSync, unlinkSync, closeSync } from 'node:fs';
import { openDatabase } from './database.js';
import { createHandler } from './handler.js';
import { createScheduler } from './scheduler.js';
import { operationalError } from './domain.js';

if (!process.env.DISCORD_TOKEN) { console.error('Set DISCORD_TOKEN in .env.'); process.exit(1); }
const databasePath = resolve(process.env.DATABASE_PATH || './data/birthdays.sqlite');
const store = openDatabase(databasePath);
const lockPath = `${databasePath}.lock`;
// Enforce a single scheduler process for this database, including normal restarts.
function acquireLock() {
  try { const fd = openSync(lockPath, 'wx'); writeFileSync(fd, String(process.pid)); closeSync(fd); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const pid = Number(readFileSync(lockPath, 'utf8'));
    if (!Number.isInteger(pid) || pid <= 0) throw new Error('Invalid lock');
    try { process.kill(pid, 0); }
    catch (probe) { if (probe.code === 'ESRCH') { unlinkSync(lockPath); return acquireLock(); } throw probe; }
    throw new Error('Already running');
  }
}
try { acquireLock(); } catch { console.error('Could not acquire database lock. Stop other instances; inspect the .lock file if necessary.'); store.close(); process.exit(1); }
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers] });
const tick = createScheduler(client, store);
let timer;
let stopping = false;
let activeTick = Promise.resolve();
let tickRunning = false;
function runTick() {
  if (stopping || tickRunning) return;
  tickRunning = true;
  activeTick = tick().finally(() => { tickRunning = false; });
}
async function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  await activeTick;
  await client.destroy();
  store.close();
  try { unlinkSync(lockPath); } catch { /* No private data in logs. */ }
}
client.on(Events.InteractionCreate, createHandler(store));
client.on(Events.Error, error => operationalError('discord_client_failed', error));
client.once(Events.ClientReady, () => {
  console.log('Birthday bot connected. Private reminders enabled.');
  runTick();
  timer = setInterval(runTick, 30_000);
});
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
try { await client.login(process.env.DISCORD_TOKEN); }
catch (error) { operationalError('login_failed', error); await shutdown(); process.exitCode = 1; }
