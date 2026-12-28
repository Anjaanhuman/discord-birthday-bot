import { ChannelType, PermissionFlagsBits, escapeMarkdown } from 'discord.js';
import { birthdayToday, localNow, localDaysAfter, operationalError } from './domain.js';

async function channelReminders(guild, store, settings, local, now, log) {
  const due = store.records(guild.id).filter(r => birthdayToday(r, localDaysAfter(local, 1)));
  if (!due.length) return;
  const channel = await guild.channels.fetch(settings.reminder_channel);
  if (!channel || channel.type !== ChannelType.GuildText || channel.guildId !== guild.id) return;
  for (const birthday of due) {
    if (store.channelDelivered(guild.id, birthday.user_id, local.date)) continue;
    try {
      const subject = await guild.members.fetch({ user: birthday.user_id, force: true });
      if (subject.user.bot) continue;
      const role = await guild.roles.fetch(settings.moderator_role);
      if (!role || role.id === guild.id) return;
      const me = await guild.members.fetchMe();
      const permissions = channel.permissionsFor(me);
      if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]) ||
          (!role.mentionable && !permissions.has(PermissionFlagsBits.MentionEveryone))) {
        log('channel_reminder_permissions_missing'); return;
      }
      const currentSettings = store.settings(guild.id);
      const currentLocal = localNow(now(), currentSettings.timezone);
      const [h, m] = currentSettings.reminder_time.split(':').map(Number);
      if (currentSettings.reminder_channel !== channel.id || currentSettings.moderator_role !== role.id ||
          currentLocal.date !== local.date || currentLocal.minute < h * 60 + m) return;
      const current = store.get(guild.id, subject.id);
      if (!current || !birthdayToday(current, localDaysAfter(currentLocal, 1))) continue;
      await channel.send({
        content: `🎂 <@&${role.id}> Kal **${escapeMarkdown(subject.displayName)}** ka birthday hai!`,
        allowedMentions: { parse: [], roles: [role.id], users: [], repliedUser: false }
      });
      store.markChannelDelivered(guild.id, subject.id, local.date);
    } catch (error) { log('channel_reminder_failed', error); }
  }
}

export function createScheduler(client, store, { now = () => new Date(), log = operationalError } = {}) {
  let running = false;
  return async function tick() {
    if (running) return;
    running = true;
    try {
      for (const guild of client.guilds.cache.values()) {
        try {
          const settings = store.settings(guild.id);
          if (!settings.moderator_role) continue;
          const local = localNow(now(), settings.timezone);
          const [hour, minute] = settings.reminder_time.split(':').map(Number);
          if (local.minute < hour * 60 + minute) continue;
          if (settings.reminder_channel) {
            await channelReminders(guild, store, settings, local, now, log);
            continue;
          }
          const birthdays = store.records(guild.id).filter(record => birthdayToday(record, local));
          if (!birthdays.length) continue;
          const role = await guild.roles.fetch(settings.moderator_role);
          if (!role || role.id === guild.id) continue;
          // Full fetch resolves current role membership; never rely on a startup snapshot.
          const members = await guild.members.fetch();
          const moderators = [...members.values()].filter(m => !m.user.bot && m.roles.cache.has(role.id));
          for (const birthday of birthdays) {
            const subject = members.get(birthday.user_id);
            if (!subject || subject.user.bot) continue;
            for (const moderator of moderators) {
              if (store.delivered(guild.id, subject.id, local.date, moderator.id)) continue;
              // A long batch must never carry yesterday's reminders into a new local day.
              if (localNow(now(), settings.timezone).date !== local.date) break;
              try {
                const currentSubject = await guild.members.fetch({ user: subject.id, force: true });
                const currentModerator = await guild.members.fetch({ user: moderator.id, force: true });
                const currentSettings = store.settings(guild.id);
                if (currentSettings.moderator_role !== role.id || !await guild.roles.fetch(role.id)) break;
                const deliveryLocal = localNow(now(), currentSettings.timezone);
                const [currentHour, currentMinute] = currentSettings.reminder_time.split(':').map(Number);
                const currentBirthday = store.get(guild.id, subject.id);
                if (deliveryLocal.date !== local.date || deliveryLocal.minute < currentHour * 60 + currentMinute) break;
                if (!currentBirthday || !birthdayToday(currentBirthday, deliveryLocal)) continue;
                if (currentModerator.user.bot || !currentModerator.roles.cache.has(role.id) || currentSubject.user.bot) continue;
                await currentModerator.send({ content: `Birthday reminder for ${guild.name}: Today is ${currentSubject.displayName}’s birthday.`, allowedMentions: { parse: [] } });
                store.markDelivered(guild.id, subject.id, local.date, moderator.id);
              } catch (error) { log('reminder_delivery_failed', error); }
            }
          }
        } catch (error) { log('guild_scheduler_failed', error); }
      }
    } finally { running = false; }
  };
}
