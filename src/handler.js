import { randomUUID } from 'node:crypto';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, ChannelType, PermissionFlagsBits } from 'discord.js';
import { canManage, isAdmin, validDate, validZone, displayDate, operationalError } from './domain.js';

export function createHandler(store, { now = () => Date.now(), confirmationMs = 60_000 } = {}) {
  const pending = new Map();
  const sweep = () => { for (const [key, value] of pending) if (value.expires <= now()) pending.delete(key); };
  return async function handle(i) {
    if (!(i.isChatInputCommand() && i.commandName === 'birthday') &&
        !(i.isButton() && i.customId.startsWith('birthday-delete:'))) return;
    try {
      // Every slow member fetch happens after a private acknowledgement.
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const reply = content => i.editReply({ content, allowedMentions: { parse: [] } });
      if (!i.inGuild()) return await reply('Use this command inside your server.');
      const member = await i.guild.members.fetch({ user: i.user.id, force: true });
      const settings = store.settings(i.guildId);
      sweep();
      if (i.isButton()) {
        const key = i.customId.slice('birthday-delete:'.length);
        const request = pending.get(key);
        if (!request || request.guild !== i.guildId) return await reply('This confirmation expired. Run /birthday delete again.');
        if (request.actor !== i.user.id) return await reply('Only the staff member who requested deletion can confirm.');
        if (!canManage(member, settings)) return await reply('You no longer have permission to manage birthdays.');
        pending.delete(key);
        // Do not delete a record changed while the confirmation was open.
        const current = store.get(i.guildId, request.target);
        if (!current || current.day !== request.day || current.month !== request.month)
          return await reply('The record changed or was removed. Run /birthday delete again.');
        store.delete(i.guildId, request.target);
        return await reply('Birthday deleted.');
      }
      const sub = i.options.getSubcommand();
      if (i.options.getSubcommandGroup(false) === 'setup') {
        if (!isAdmin(member)) return await reply('Only a server Administrator can configure the bot.');
        if (sub === 'view') return await reply(`Moderator role: ${settings.moderator_role ? `<@&${settings.moderator_role}>` : 'not configured'}\nBirthday-manager roles: ${settings.manager_roles.map(id => `<@&${id}>`).join(', ') || 'none'}\nTime zone: ${settings.timezone}\nReminder time: ${settings.reminder_time}\nDelivery: ${settings.reminder_channel ? `<#${settings.reminder_channel}> (visible to everyone with channel access)` : 'moderator DMs'}\nDays before birthday: ${settings.reminder_days_before}`);
        if (sub === 'channel') {
          const chosen = i.options.getChannel('channel', true);
          const channel = await i.guild.channels.fetch(chosen.id);
          if (!channel || channel.type !== ChannelType.GuildText || channel.guildId !== i.guildId)
            return await reply('Choose a text channel in this server.');
          const me = await i.guild.members.fetchMe();
          const permissions = channel.permissionsFor(me);
          if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]))
            return await reply('Give the bot View Channel and Send Messages permissions in that channel first.');
          const role = settings.moderator_role && await i.guild.roles.fetch(settings.moderator_role);
          if (role && !role.mentionable && !permissions.has(PermissionFlagsBits.MentionEveryone))
            return await reply('To notify the configured role, enable that role’s mention setting or grant this bot Mention @everyone, @here, and All Roles in the selected channel.');
          settings.reminder_channel = channel.id;
          settings.reminder_days_before = 1;
        } else if (sub === 'time') {
          const time = i.options.getString('time', true);
          if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return await reply('Use 24-hour HH:mm, for example 20:00 for 8 PM.');
          settings.reminder_time = time;
        } else if (sub === 'schedule') {
          const zone = i.options.getString('timezone', true);
          const time = i.options.getString('time', true);
          if (!validZone(zone) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))
            return await reply('Use a valid IANA time zone (such as Asia/Kolkata) and 24-hour HH:mm time.');
          settings.timezone = zone; settings.reminder_time = time;
        } else {
          const chosen = i.options.getRole('role', true);
          const role = await i.guild.roles.fetch(chosen.id);
          if (!role || role.id === i.guildId) return await reply('Choose an existing server role other than @everyone.');
          if (sub === 'moderator-role') settings.moderator_role = role.id;
          if (sub === 'manager-add') settings.manager_roles = [...new Set([...settings.manager_roles, role.id])];
          if (sub === 'manager-remove') settings.manager_roles = settings.manager_roles.filter(id => id !== role.id);
        }
        store.saveSettings(i.guildId, settings);
        return await reply(`Birthday settings updated. Reminder time: ${settings.reminder_time} (${settings.timezone}).${settings.reminder_channel ? ' Channel reminders are sent one day before the birthday; DMs are disabled.' : ''}`);
      }
      if (sub === 'me') {
        const saved = store.get(i.guildId, i.user.id);
        return await reply(saved ? `Your saved birthday is ${displayDate(saved)}.` : 'No birthday saved. Use /birthday add day:15 month:8.');
      }
      if (sub !== 'add' && !canManage(member, settings)) return await reply('Only an Administrator, configured moderator, or birthday manager can manage saved birthdays.');
      const target = sub === 'add' ? i.user.id : i.options.getUser('member', true).id;
      if (sub === 'delete') {
        const saved = store.get(i.guildId, target);
        if (!saved) return await reply('This member has no saved birthday.');
        const key = randomUUID();
        pending.set(key, { guild: i.guildId, actor: i.user.id, target, day: saved.day, month: saved.month, expires: now() + confirmationMs });
        return await i.editReply({ content: 'Delete this member’s saved birthday? This private confirmation expires in 60 seconds.',
          allowedMentions: { parse: [] }, components: [new ActionRowBuilder().addComponents(new ButtonBuilder()
            .setCustomId(`birthday-delete:${key}`).setLabel('Confirm deletion').setStyle(ButtonStyle.Danger))] });
      }
      const day = i.options.getInteger('day', true), month = i.options.getInteger('month', true);
      if (!validDate(day, month)) return await reply('That date is invalid. Use a real day and month; February 29 is allowed.');
      if (sub === 'add') return await reply(store.add(i.guildId, target, day, month)
        ? `Your birthday was saved as ${displayDate({day, month})}.${settings.reminder_channel ? ` A reminder will be posted in <#${settings.reminder_channel}> one day before your birthday.` : ''}`
        : 'Your birthday is already saved. Contact a moderator for changes.');
      return await reply(store.edit(i.guildId, target, day, month) ? 'Birthday updated.' : 'This member has no saved birthday.');
    } catch (error) {
      operationalError('interaction_failed', error);
      try {
        const content = 'Unable to complete that action. Please try again.';
        if (i.deferred || i.replied) await i.editReply({ content, components: [], allowedMentions: { parse: [] } });
        else await i.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      } catch (replyError) { operationalError('private_reply_failed', replyError); }
    }
  };
}
