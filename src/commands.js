import { SlashCommandBuilder, InteractionContextType, ChannelType } from 'discord.js';
const dateOptions = sub => sub
  .addIntegerOption(o => o.setName('day').setDescription('Day of month').setRequired(true).setMinValue(1).setMaxValue(31))
  .addIntegerOption(o => o.setName('month').setDescription('Month number').setRequired(true).setMinValue(1).setMaxValue(12));
const memberOption = sub => sub.addUserOption(o => o.setName('member').setDescription('Member with a saved birthday').setRequired(true));
const roleOption = sub => sub.addRoleOption(o => o.setName('role').setDescription('Server role (not @everyone)').setRequired(true));
export const command = new SlashCommandBuilder().setName('birthday').setDescription('Birthday registration and reminders')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand(s => dateOptions(s.setName('add').setDescription('Save your birthday privately')))
  .addSubcommand(s => s.setName('me').setDescription('Show your own birthday privately'))
  .addSubcommand(s => dateOptions(memberOption(s.setName('edit').setDescription('Staff: update a saved birthday'))))
  .addSubcommand(s => memberOption(s.setName('delete').setDescription('Staff: delete a saved birthday')))
  .addSubcommandGroup(g => g.setName('setup').setDescription('Administrator settings')
    .addSubcommand(s => s.setName('channel').setDescription('Send day-before role reminders in this channel instead of DMs')
      .addChannelOption(o => o.setName('channel').setDescription('Channel where birthday reminders will be visible').setRequired(true).addChannelTypes(ChannelType.GuildText)))
    .addSubcommand(s => s.setName('time').setDescription('Change the daily reminder time in the configured timezone')
      .addStringOption(o => o.setName('time').setDescription('24-hour HH:mm: 20:00 means 8 PM').setRequired(true).setMaxLength(5)))
    .addSubcommand(s => roleOption(s.setName('moderator-role').setDescription('Set the role that receives reminders')))
    .addSubcommand(s => roleOption(s.setName('manager-add').setDescription('Allow a role to manage birthdays')))
    .addSubcommand(s => roleOption(s.setName('manager-remove').setDescription('Remove a birthday manager role')))
    .addSubcommand(s => s.setName('schedule').setDescription('Set local reminder time and IANA time zone')
      .addStringOption(o => o.setName('timezone').setDescription('IANA zone, for example Asia/Kolkata').setRequired(true).setMaxLength(100))
      .addStringOption(o => o.setName('time').setDescription('24-hour HH:mm, for example 09:00').setRequired(true).setMaxLength(5)))
    .addSubcommand(s => s.setName('view').setDescription('View settings privately')));
