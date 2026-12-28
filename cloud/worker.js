// HTTP interactions + cron: no persistent Gateway connection or local computer required.
const EPHEMERAL = 64;
const json = (value, status = 200) => Response.json(value, { status });
const reply = (content, extra = {}) => ({ content, allowed_mentions: { parse: [] }, ...extra });
const log = (label, error) => console.error(label, Number.isInteger(error?.status) ? error.status : 'operation_failed');
const validTime = value => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const validDate = (d,m) => Number.isInteger(d) && Number.isInteger(m) && m>=1 && m<=12 && d>=1 && d<=[31,29,31,30,31,30,31,31,30,31,30,31][m-1];
const dateLabel = r => `${r.day}/${r.month}`;
const escapeName = s => String(s).replace(/[\\*_~`|>\[\]]/g, '\\$&');
const permissionsHas = (bits, required) => (bits & 8n) !== 0n || (bits & required) === required;
const statement = (env, sql, ...values) => env.DB.prepare(sql).bind(...values);
const first = (env, sql, ...values) => statement(env, sql, ...values).first();
const run = (env, sql, ...values) => statement(env, sql, ...values).run();
async function api(env, path, method = 'GET', body) {
  const r = await fetch(`https://discord.com/api/v10${path}`, {
    method, headers: { Authorization: `Bot ${env.DISCORD_TOKEN}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(12000)
  });
  if (!r.ok) throw { status: r.status };
  return r.status === 204 ? null : r.json();
}
async function settings(env, guild) {
  await run(env, 'INSERT OR IGNORE INTO settings(guild_id) VALUES (?)', guild);
  const s = await first(env, 'SELECT * FROM settings WHERE guild_id=?', guild);
  return { ...s, manager_roles: JSON.parse(s.manager_roles) };
}
async function saveSettings(env, guild, s) {
  await run(env, 'UPDATE settings SET moderator_role=?,manager_roles=?,timezone=?,reminder_time=?,reminder_channel=?,reminder_days_before=1 WHERE guild_id=?',
    s.moderator_role, JSON.stringify(s.manager_roles), s.timezone, s.reminder_time, s.reminder_channel, guild);
}
async function actorPermissions(env, guild, user) {
  const [member, roles, g] = await Promise.all([
    api(env, `/guilds/${guild}/members/${user}`), api(env, `/guilds/${guild}/roles`), api(env, `/guilds/${guild}`)
  ]);
  const bits = roles.filter(r => r.id === guild || member.roles.includes(r.id)).reduce((p,r) => p | BigInt(r.permissions), 0n);
  return { member, roles, admin: g.owner_id === user || permissionsHas(bits, 8n) };
}
function canManage(actor, s) {
  return actor.admin || actor.member.roles.includes(s.moderator_role) || s.manager_roles.some(r => actor.member.roles.includes(r));
}
export function localClock(now, timezone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year:'numeric', month:'2-digit',
    day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' }).formatToParts(now)
    .filter(p=>p.type!=='literal').map(p=>[p.type,p.value]));
  return { year:+p.year,month:+p.month,day:+p.day,date:`${p.year}-${p.month}-${p.day}`,minute:+p.hour*60 + +p.minute };
}
export function tomorrow(local) {
  const d = new Date(Date.UTC(local.year, local.month-1, local.day+1));
  return { year:d.getUTCFullYear(),month:d.getUTCMonth()+1,day:d.getUTCDate() };
}
function observedTomorrow(r, local) {
  const t = tomorrow(local);
  const leap = t.year%4===0 && (t.year%100!==0 || t.year%400===0);
  return r.month===t.month && (r.month===2 && r.day===29 && !leap ? 28 : r.day)===t.day;
}
function effectivePermissions(guild, member, roles, channel) {
  let bits = roles.filter(r=>r.id===guild || member.roles.includes(r.id)).reduce((p,r)=>p|BigInt(r.permissions),0n);
  if (bits & 8n) return bits;
  const overwrites = channel.permission_overwrites || [];
  const everyone = overwrites.find(o=>o.id===guild);
  if (everyone) bits = (bits & ~BigInt(everyone.deny)) | BigInt(everyone.allow);
  const matching = overwrites.filter(o=>o.type===0 && member.roles.includes(o.id));
  bits = (bits & ~matching.reduce((p,o)=>p|BigInt(o.deny),0n)) | matching.reduce((p,o)=>p|BigInt(o.allow),0n);
  const own = overwrites.find(o=>o.type===1 && o.id===member.user.id);
  if (own) bits = (bits & ~BigInt(own.deny)) | BigInt(own.allow);
  return bits;
}
async function channelReady(env, guild, channelId, roleId) {
  const [channel, roles, me] = await Promise.all([api(env, `/channels/${channelId}`),
    api(env, `/guilds/${guild}/roles`),api(env, `/guilds/${guild}/members/${env.APPLICATION_ID}`)]);
  const role = roles.find(r=>r.id===roleId && r.id!==guild);
  if (channel.guild_id!==guild || channel.type!==0 || !role) return false;
  const p = effectivePermissions(guild,me,roles,channel);
  return permissionsHas(p,1024n|2048n) && (role.mentionable || permissionsHas(p,131072n));
}
export async function handleCommand(i, env) {
  const guild = i.guild_id, user = i.member?.user?.id;
  if (guild!==env.GUILD_ID || !user) return reply('Use this bot in the configured server.');
  const s = await settings(env,guild);
  const actor = await actorPermissions(env,guild,user);
  if (i.type===3) {
    if (!i.data.custom_id?.startsWith('birthday-delete:')) return reply('Unknown confirmation.');
    const key = i.data.custom_id.slice('birthday-delete:'.length);
    const c = await first(env,'SELECT * FROM confirmations WHERE id=? AND guild_id=?',key,guild);
    if (!c || c.expires<=Date.now()) return reply('Confirmation expired. Run /birthday delete again.');
    if (c.actor!==user) return reply('Only the staff member who requested deletion can confirm.');
    if (!canManage(actor,s)) return reply('You no longer have permission to manage birthdays.');
    const consumed = await run(env,'DELETE FROM confirmations WHERE id=?',key);
    if (!consumed.meta.changes) return reply('Confirmation already used.');
    const result = await run(env,'DELETE FROM birthdays WHERE guild_id=? AND user_id=? AND day=? AND month=?',guild,c.target,c.day,c.month);
    return reply(result.meta.changes ? 'Birthday deleted.' : 'The record changed or was removed. Run the command again.');
  }
  if (i.data.name!=='birthday') return reply('Unknown command.');
  const root = i.data.options?.[0];
  const sub = root?.name==='setup' ? root.options?.[0] : root;
  const options = Object.fromEntries((sub?.options || []).map(o=>[o.name,o.value]));
  const name = sub?.name;
  if (root?.name==='setup') {
    if (!actor.admin) return reply('Only a server Administrator can configure the bot.');
    if (name==='view') return reply(`Reminder channel: ${s.reminder_channel ? `<#${s.reminder_channel}>` : 'not configured'}\nRole: ${s.moderator_role ? `<@&${s.moderator_role}>` : 'not configured'}\nTime: ${s.reminder_time} (${s.timezone})\nReminders: one day before birthdays\nManager roles: ${s.manager_roles.map(r=>`<@&${r}>`).join(', ') || 'none'}`);
    if (name==='time' || name==='schedule') {
      if (!validTime(options.time)) return reply('Use 24-hour HH:mm, for example 20:00 for 8 PM.');
      if (name==='schedule') {
        try { localClock(new Date(),options.timezone); } catch { return reply('Use a valid IANA time zone such as Asia/Kolkata.'); }
        s.timezone=options.timezone;
      }
      s.reminder_time=options.time;
    } else if (name==='channel') {
      if (!s.moderator_role) return reply('Configure the moderator role first.');
      if (!await channelReady(env,guild,options.channel,s.moderator_role))
        return reply('Select a server text channel where the bot can View Channel, Send Messages, and mention the configured role.');
      s.reminder_channel=options.channel;
    } else if (['moderator-role','manager-add','manager-remove'].includes(name)) {
      const role = actor.roles.find(r=>r.id===options.role && r.id!==guild);
      if (!role) return reply('Choose an existing role other than @everyone.');
      if (name==='moderator-role') s.moderator_role=role.id;
      if (name==='manager-add') s.manager_roles=[...new Set([...s.manager_roles,role.id])];
      if (name==='manager-remove') s.manager_roles=s.manager_roles.filter(r=>r!==role.id);
    } else return reply('Unknown setup command.');
    await saveSettings(env,guild,s);
    return reply(`Settings updated. Day-before reminders at ${s.reminder_time} (${s.timezone}).`);
  }
  if (name==='me') {
    const r=await first(env,'SELECT day,month FROM birthdays WHERE guild_id=? AND user_id=?',guild,user);
    return reply(r ? `Your saved birthday is ${dateLabel(r)}.` : 'Use /birthday add to save your day and month.');
  }
  if (name!=='add' && !canManage(actor,s)) return reply('Only an Administrator, configured moderator, or birthday manager can manage birthdays.');
  const target=name==='add' ? user : options.member;
  if (name==='delete') {
    const r=await first(env,'SELECT day,month FROM birthdays WHERE guild_id=? AND user_id=?',guild,target);
    if (!r) return reply('This member has no saved birthday.');
    await run(env,'DELETE FROM confirmations WHERE expires<=?',Date.now());
    const key=crypto.randomUUID();
    await run(env,'INSERT INTO confirmations VALUES (?,?,?,?,?,?,?)',key,guild,user,target,r.day,r.month,Date.now()+60000);
    return reply('Delete this saved birthday? Confirmation expires in 60 seconds.',{components:[{type:1,components:[{
      type:2,style:4,label:'Confirm deletion',custom_id:`birthday-delete:${key}` }]}]});
  }
  if (!['add','edit'].includes(name)) return reply('Unknown birthday command.');
  if (!validDate(options.day,options.month)) return reply('Invalid date. February 29 is allowed; birth year is not collected.');
  if (name==='add') {
    const result=await run(env,'INSERT OR IGNORE INTO birthdays VALUES (?,?,?,?)',guild,user,options.day,options.month);
    return reply(result.meta.changes ? `Birthday saved as ${dateLabel(options)}. A reminder will be visible in the configured channel one day before your birthday.`
      : 'Your birthday is already saved. Contact a moderator for changes.');
  }
  const result=await run(env,'UPDATE birthdays SET day=?,month=? WHERE guild_id=? AND user_id=?',options.day,options.month,guild,target);
  return reply(result.meta.changes ? 'Birthday updated.' : 'This member has no saved birthday.');
}
export async function sendReminders(env, now = () => new Date()) {
  const guild=env.GUILD_ID, owner=crypto.randomUUID();
  const lease=await run(env,`INSERT INTO leases VALUES (?,?,?) ON CONFLICT(guild_id) DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE leases.expires<?`,guild,owner,Date.now()+120000,Date.now());
  if (!lease.meta.changes) return;
  try {
    const s=await settings(env,guild);
    if (!s.reminder_channel || !s.moderator_role) return;
    const local=localClock(now(),s.timezone), [h,m]=s.reminder_time.split(':').map(Number);
    if (local.minute<h*60+m) return;
    const t=tomorrow(local), leap=t.year%4===0 && (t.year%100!==0 || t.year%400===0);
    const due=await statement(env,`SELECT b.* FROM birthdays b LEFT JOIN channel_deliveries d ON b.guild_id=d.guild_id AND b.user_id=d.user_id AND d.local_date=?
      WHERE b.guild_id=? AND b.month=? AND (b.day=? OR (?=1 AND b.day=29)) AND d.user_id IS NULL LIMIT 5`,
      local.date,guild,t.month,t.day,t.month===2 && t.day===28 && !leap ? 1 : 0).all();
    if (!due.results.length || !await channelReady(env,guild,s.reminder_channel,s.moderator_role)) return;
    for (const r of due.results) {
      try {
        const subject=await api(env,`/guilds/${guild}/members/${r.user_id}`);
        if (subject.user.bot) continue;
        const currentSettings=await settings(env,guild), clock=localClock(now(),currentSettings.timezone);
        const [ch,cm]=currentSettings.reminder_time.split(':').map(Number);
        if (clock.date!==local.date || clock.minute<ch*60+cm || currentSettings.reminder_channel!==s.reminder_channel || currentSettings.moderator_role!==s.moderator_role) return;
        const current=await first(env,'SELECT * FROM birthdays WHERE guild_id=? AND user_id=?',guild,r.user_id);
        if (!current || !observedTomorrow(current,clock)) continue;
        // Deterministic Discord nonce reduces send/commit ambiguity for short retries.
        const data=new TextEncoder().encode(`${guild}:${r.user_id}:${local.date}`);
        const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',data));
        const nonce=[...hash.slice(0,12)].map(b=>b.toString(16).padStart(2,'0')).join('');
        await api(env,`/channels/${s.reminder_channel}/messages`,'POST',{
          content:`🎂 <@&${s.moderator_role}> Kal **${escapeName(subject.nick || subject.user.global_name || subject.user.username)}** ka birthday hai!`,
          allowed_mentions:{parse:[],roles:[s.moderator_role],users:[],replied_user:false},nonce,enforce_nonce:true
        });
        await run(env,'INSERT OR IGNORE INTO channel_deliveries VALUES (?,?,?)',guild,r.user_id,local.date);
      } catch (error) { log('cloud_reminder_failed',error); }
    }
  } finally { await run(env,'DELETE FROM leases WHERE guild_id=? AND owner=?',guild,owner); }
}
function hexBytes(value, length) {
  if (!new RegExp(`^[0-9a-fA-F]{${length*2}}$`).test(value || '')) return null;
  return Uint8Array.from(value.match(/../g),s=>parseInt(s,16));
}
export async function verifyRequest(request, body, publicKey) {
  const signature=hexBytes(request.headers.get('x-signature-ed25519'),64), key=hexBytes(publicKey,32);
  const timestamp=request.headers.get('x-signature-timestamp');
  if (!signature || !key || !/^\d+$/.test(timestamp || '') || Math.abs(Date.now()/1000-Number(timestamp))>300) return false;
  try {
    const imported=await crypto.subtle.importKey('raw',key,{name:'Ed25519'},false,['verify']);
    return await crypto.subtle.verify('Ed25519',imported,signature,new TextEncoder().encode(timestamp+body));
  } catch { return false; }
}
async function finish(i,env) {
  let result;
  try { result=await handleCommand(i,env); } catch(error) { log('cloud_interaction_failed',error);result=reply('Unable to complete that action. Please try again.'); }
  try { await api(env,`/webhooks/${env.APPLICATION_ID}/${i.token}/messages/@original`,'PATCH',result); }
  catch(error) { log('cloud_private_reply_failed',error); }
}
export default {
  async fetch(request,env,ctx) {
    const url=new URL(request.url);
    if (request.method==='GET' && url.pathname==='/health') return json({service:'janamdin',status:'ok'});
    if (request.method!=='POST' || url.pathname!=='/interactions') return new Response('Not found',{status:404});
    if (Number(request.headers.get('content-length'))>65536) return new Response('Too large',{status:413});
    const body=await request.text();
    if (body.length>65536) return new Response('Too large',{status:413});
    if (!await verifyRequest(request,body,env.DISCORD_PUBLIC_KEY)) return new Response('Unauthorized',{status:401});
    let i; try { i=JSON.parse(body); } catch { return new Response('Invalid JSON',{status:400}); }
    if (i.type===1) return json({type:1});
    if (i.application_id!==env.APPLICATION_ID || ![2,3].includes(i.type)) return new Response('Invalid interaction',{status:400});
    ctx.waitUntil(finish(i,env));
    return json({type:5,data:{flags:EPHEMERAL}});
  },
  scheduled(controller,env,ctx) { ctx.waitUntil(sendReminders(env).catch(e=>log('cloud_scheduler_failed',e))); }
};
