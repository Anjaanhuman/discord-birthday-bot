import { PermissionFlagsBits } from 'discord.js';

export function validDate(day, month) {
  return Number.isInteger(day) && Number.isInteger(month) && month >= 1 && month <= 12
    && day >= 1 && day <= [31,29,31,30,31,30,31,31,30,31,30,31][month - 1];
}
export const isAdmin = member => member.permissions.has(PermissionFlagsBits.Administrator);
export function canManage(member, settings) {
  return isAdmin(member) || (settings.moderator_role && member.roles.cache.has(settings.moderator_role))
    || settings.manager_roles.some(id => member.roles.cache.has(id));
}
export function validZone(zone) {
  try { new Intl.DateTimeFormat('en', { timeZone: zone }).format(); return true; }
  catch { return false; }
}
export function localNow(now, zone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(now).filter(p => p.type !== 'literal').map(p => [p.type, p.value]));
  return { year: +parts.year, month: +parts.month, day: +parts.day,
    date: `${parts.year}-${parts.month}-${parts.day}`, minute: +parts.hour * 60 + +parts.minute };
}
export function birthdayToday(record, local) {
  const leap = local.year % 4 === 0 && (local.year % 100 !== 0 || local.year % 400 === 0);
  const day = record.month === 2 && record.day === 29 && !leap ? 28 : record.day;
  return record.month === local.month && day === local.day;
}
export const displayDate = record => `${record.day} ${['January','February','March','April','May','June','July','August','September','October','November','December'][record.month - 1]}`;
export function localDaysAfter(local, days) {
  // Calendar arithmetic, independent of timezone offsets and DST day length.
  const shifted = new Date(Date.UTC(local.year, local.month - 1, local.day + days));
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() };
}
// Log only allowlisted operational labels and numeric API codes, never error messages or payloads.
export function operationalError(label, error) {
  console.error(label, typeof error?.code === 'number' ? error.code : 'operation_failed');
}
