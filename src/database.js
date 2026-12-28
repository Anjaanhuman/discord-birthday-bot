import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDatabase(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS birthdays (
      guild_id TEXT NOT NULL, user_id TEXT NOT NULL, day INTEGER NOT NULL, month INTEGER NOT NULL,
      PRIMARY KEY(guild_id,user_id));
    CREATE TABLE IF NOT EXISTS settings (
      guild_id TEXT PRIMARY KEY, moderator_role TEXT, manager_roles TEXT NOT NULL DEFAULT '[]',
      timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata', reminder_time TEXT NOT NULL DEFAULT '09:00');
    CREATE TABLE IF NOT EXISTS deliveries (
      guild_id TEXT NOT NULL, user_id TEXT NOT NULL, local_date TEXT NOT NULL, moderator_id TEXT NOT NULL,
      PRIMARY KEY(guild_id,user_id,local_date,moderator_id));`);
  const columns = db.prepare('PRAGMA table_info(settings)').all().map(c => c.name);
  if (!columns.includes('reminder_channel')) db.exec('ALTER TABLE settings ADD COLUMN reminder_channel TEXT');
  if (!columns.includes('reminder_days_before')) db.exec('ALTER TABLE settings ADD COLUMN reminder_days_before INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE TABLE IF NOT EXISTS channel_deliveries (
    guild_id TEXT NOT NULL, user_id TEXT NOT NULL, local_date TEXT NOT NULL,
    PRIMARY KEY(guild_id,user_id,local_date));`);
  return {
    close: () => db.close(),
    settings(guild) {
      db.prepare('INSERT OR IGNORE INTO settings(guild_id) VALUES (?)').run(guild);
      const row = db.prepare('SELECT * FROM settings WHERE guild_id=?').get(guild);
      return { ...row, manager_roles: JSON.parse(row.manager_roles) };
    },
    saveSettings(guild, s) {
      db.prepare('UPDATE settings SET moderator_role=?,manager_roles=?,timezone=?,reminder_time=?,reminder_channel=?,reminder_days_before=? WHERE guild_id=?')
        .run(s.moderator_role, JSON.stringify(s.manager_roles), s.timezone, s.reminder_time, s.reminder_channel ?? null, s.reminder_days_before ?? 0, guild);
    },
    get: (guild, user) => db.prepare('SELECT * FROM birthdays WHERE guild_id=? AND user_id=?').get(guild,user),
    add: (guild,user,day,month) => db.prepare('INSERT OR IGNORE INTO birthdays VALUES (?,?,?,?)').run(guild,user,day,month).changes > 0,
    edit: (guild,user,day,month) => db.prepare('UPDATE birthdays SET day=?,month=? WHERE guild_id=? AND user_id=?').run(day,month,guild,user).changes > 0,
    delete: (guild,user) => db.prepare('DELETE FROM birthdays WHERE guild_id=? AND user_id=?').run(guild,user).changes > 0,
    records: guild => db.prepare('SELECT * FROM birthdays WHERE guild_id=?').all(guild),
    delivered: (g,u,d,m) => !!db.prepare('SELECT 1 FROM deliveries WHERE guild_id=? AND user_id=? AND local_date=? AND moderator_id=?').get(g,u,d,m),
    markDelivered: (g,u,d,m) => db.prepare('INSERT OR IGNORE INTO deliveries VALUES (?,?,?,?)').run(g,u,d,m)
    ,channelDelivered: (g,u,d) => !!db.prepare('SELECT 1 FROM channel_deliveries WHERE guild_id=? AND user_id=? AND local_date=?').get(g,u,d)
    ,markChannelDelivered: (g,u,d) => db.prepare('INSERT OR IGNORE INTO channel_deliveries VALUES (?,?,?)').run(g,u,d)
  };
}
