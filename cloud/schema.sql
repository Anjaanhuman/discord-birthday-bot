CREATE TABLE IF NOT EXISTS birthdays (
 guild_id TEXT NOT NULL, user_id TEXT NOT NULL, day INTEGER NOT NULL, month INTEGER NOT NULL,
 PRIMARY KEY(guild_id,user_id));
CREATE TABLE IF NOT EXISTS settings (
 guild_id TEXT PRIMARY KEY, moderator_role TEXT, manager_roles TEXT NOT NULL DEFAULT '[]',
 timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata', reminder_time TEXT NOT NULL DEFAULT '20:00',
 reminder_channel TEXT, reminder_days_before INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS channel_deliveries (
 guild_id TEXT NOT NULL, user_id TEXT NOT NULL, local_date TEXT NOT NULL,
 PRIMARY KEY(guild_id,user_id,local_date));
CREATE TABLE IF NOT EXISTS confirmations (
 id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, actor TEXT NOT NULL, target TEXT NOT NULL,
 day INTEGER NOT NULL, month INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS leases (guild_id TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS birthdays_month_day ON birthdays(guild_id,month,day);
