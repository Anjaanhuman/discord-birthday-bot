import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageFlags, PermissionFlagsBits, ChannelType } from 'discord.js';
import { canManage, validDate, validZone, birthdayToday, localNow, localDaysAfter } from '../src/domain.js';
import { openDatabase } from '../src/database.js';
import { createHandler } from '../src/handler.js';
import { createScheduler } from '../src/scheduler.js';
import { command } from '../src/commands.js';

function member(id, roles = [], admin = false, bot = false) {
  return { id, displayName: id, user: { bot }, roles: { cache: new Map(roles.map(r => [r, true])) },
    permissions: { has: bit => admin && bit === PermissionFlagsBits.Administrator }, async send() {} };
}
function interaction(actor, sub, { group = null, target = 'target', day = 15, month = 8, customId,
  role = 'mod', zone = 'Asia/Kolkata', time = '09:00' } = {}) {
  const calls = [];
  return { calls, commandName: 'birthday', customId, guildId: 'guild', user: { id: actor.id },
    deferred: false, replied: false, isChatInputCommand: () => !customId, isButton: () => !!customId, inGuild: () => true,
    guild: { members: { fetch: async () => actor }, roles: { fetch: async id => ({ id }) } },
    options: { getSubcommand: () => sub, getSubcommandGroup: () => group,
      getUser: () => ({ id: target }), getInteger: key => key === 'day' ? day : month,
      getRole: () => ({ id: role }), getString: key => key === 'timezone' ? zone : time },
    async deferReply(payload) { calls.push(['defer', payload]); this.deferred = true; },
    async editReply(payload) { calls.push(['edit', payload]); },
    async reply(payload) { calls.push(['reply', payload]); this.replied = true; }
  };
}
const last = i => i.calls.at(-1)[1].content;
function privateReply(i) {
  assert.equal(i.calls[0][1].flags, MessageFlags.Ephemeral);
  assert.ok(i.calls.every(([method, payload]) => method !== 'reply' || payload.flags === MessageFlags.Ephemeral));
}

test('date validation, leap observation, IANA zones and local midnight', () => {
  assert.equal(validDate(31,4), false); assert.equal(validDate(29,2), true);
  for (const [d,m] of [[0,1],[32,1],[1,0],[1,13],[1.5,2]]) assert.equal(validDate(d,m), false);
  assert.equal(validZone('Asia/Kolkata'), true); assert.equal(validZone('Fake/Zone'), false);
  assert.equal(birthdayToday({day:29,month:2},{day:28,month:2,year:2025}),true);
  assert.equal(birthdayToday({day:29,month:2},{day:28,month:2,year:2024}),false);
  assert.equal(birthdayToday({day:29,month:2},{day:29,month:2,year:2024}),true);
  assert.equal(birthdayToday({day:29,month:2},{day:28,month:2,year:2100}),true);
  assert.equal(localNow(new Date('2025-08-14T18:30:00Z'),'Asia/Kolkata').minute,0);
});
test('management permissions: ordinary denied, admin/mod/configured manager allowed', () => {
  const s = { moderator_role:'mod', manager_roles:['manager'] };
  assert.equal(!!canManage(member('ordinary'),s),false);
  for (const m of [member('admin',[],true),member('mod',['mod']),member('manager',['manager'])]) assert.ok(canManage(m,s));
  assert.equal(!!canManage(member('unconfigured',['ManageGuild']),s),false);
});
test('guild isolation, unique records, update missing and persistent delivery state', () => {
  const dir = mkdtempSync(join(tmpdir(),'birthday-test-')); const path = join(dir,'test.sqlite');
  let db = openDatabase(path);
  try {
    assert.equal(db.add('a','u',1,1),true); assert.equal(db.add('a','u',2,2),false);
    assert.equal(db.add('b','u',2,2),true); assert.equal(db.get('a','u').day,1);
    assert.equal(db.edit('a','missing',1,1),false);
    db.markDelivered('a','u','2025-01-01','mod'); db.close(); db = openDatabase(path);
    assert.equal(db.delivered('a','u','2025-01-01','mod'),true);
    assert.equal(db.delivered('b','u','2025-01-01','mod'),false);
  } finally { db.close(); rmSync(dir,{recursive:true,force:true}); }
});
test('all member command replies are private; add cannot overwrite; me reads only self', async () => {
  const db = openDatabase(':memory:'); const handle = createHandler(db);
  try {
    for (const sub of ['add','add','me','edit','delete']) {
      const i = interaction(member('ordinary'),sub); await handle(i); privateReply(i);
      if (sub === 'edit' || sub === 'delete') assert.match(last(i),/Only an Administrator/);
      if (sub === 'me') assert.match(last(i),/15 August/);
    }
    const i = interaction(member('ordinary'),'add',{day:31,month:4}); await handle(i); assert.match(last(i),/invalid/);
    const duplicate = interaction(member('ordinary'),'add',{day:1,month:1}); await handle(duplicate);
    assert.match(last(duplicate),/already saved/); assert.equal(db.get('guild','ordinary').day,15);
  } finally { db.close(); }
});
test('setup administrator gate, role rejection, schedule validation, private settings', async () => {
  const db = openDatabase(':memory:'); const handle = createHandler(db);
  try {
    const denied = interaction(member('mod',['mod']),'view',{group:'setup'}); await handle(denied); assert.match(last(denied),/Only a server Administrator/);
    for (const [sub, opts, match] of [
      ['moderator-role',{role:'guild'},/other than @everyone/],
      ['schedule',{zone:'Bad/Zone'},/valid IANA/],
      ['schedule',{time:'24:00'},/24-hour/],
      ['moderator-role',{},/updated/], ['manager-add',{role:'manager'},/updated/],
      ['view',{},/manager/], ['manager-remove',{role:'manager'},/updated/]]) {
      const i = interaction(member('admin',[],true),sub,{group:'setup',...opts}); await handle(i); privateReply(i); assert.match(last(i),match);
    }
    assert.deepEqual(db.settings('guild').manager_roles,[]);
  } finally { db.close(); }
});
test('staff edit, confirmation owner, permission recheck, expiry, and deletion', async () => {
  const db = openDatabase(':memory:'); let time = 0; const handle = createHandler(db,{now:()=>time});
  const s = db.settings('guild'); s.moderator_role = 'mod'; db.saveSettings('guild',s);
  db.add('guild','target',1,1);
  try {
    const edit = interaction(member('staff',['mod']),'edit'); await handle(edit); assert.match(last(edit),/updated/);
    const missing = interaction(member('staff',['mod']),'edit',{target:'missing'}); await handle(missing); assert.match(last(missing),/no saved/);
    const request = async () => {
      const i = interaction(member('staff',['mod']),'delete'); await handle(i); privateReply(i);
      return i.calls.at(-1)[1].components[0].components[0].data.custom_id;
    };
    let id = await request();
    const other = interaction(member('other',['mod']),'',{customId:id}); await handle(other); assert.match(last(other),/Only the staff/);
    const revoked = interaction(member('staff'),'',{customId:id}); await handle(revoked); assert.match(last(revoked),/no longer/);
    time = 60_001;
    const expired = interaction(member('staff',['mod']),'',{customId:id}); await handle(expired); assert.match(last(expired),/expired/);
    id = await request();
    const confirm = interaction(member('staff',['mod']),'',{customId:id}); await handle(confirm); privateReply(confirm);
    assert.match(last(confirm),/deleted/); assert.equal(db.get('guild','target'),undefined);
    await handle(confirm); assert.match(last(confirm),/expired/);
  } finally { db.close(); }
});
test('unexpected interaction errors remain private', async () => {
  const db = openDatabase(':memory:'); const i = interaction(member('u'),'me');
  i.guild.members.fetch = async () => { throw {code:10007}; };
  await createHandler(db)(i); privateReply(i); assert.match(last(i),/Unable/); db.close();
});

function schedulerFixture() {
  const db = openDatabase(':memory:'); const s = db.settings('guild'); s.moderator_role='mod'; db.saveSettings('guild',s);
  const members = new Map(); const sent = []; const errors=[];
  for (const m of [member('subject'),member('moderator',['mod']),member('closed',['mod']),member('admin',[],true),member('manager',['manager']),member('bot',['mod'],false,true)]) {
    m.send = async payload => { if (m.id==='closed') throw {code:50007}; sent.push([m.id,payload]); }; members.set(m.id,m);
  }
  let role = {id:'mod'};
  const guild = {id:'guild', name:'Server', roles:{fetch:async()=>role}, members:{fetch:async options=> {
    if (!options) return members;
    const m=members.get(options.user); if (!m) throw {code:10007}; return m;
  }}};
  let date = new Date('2025-02-28T04:00:00Z');
  db.add('guild','subject',29,2); db.add('guild','departed',28,2);
  const tick = createScheduler({guilds:{cache:new Map([['guild',guild]])}},db,{now:()=>date,log:(...e)=>errors.push(e)});
  return {db,members,sent,errors,tick,guild,setRole:r=>role=r,setDate:d=>date=new Date(d)};
}
test('moderator-only DMs, closed DMs continue, departed subjects skipped, leap catch-up and deduplication', async () => {
  const f = schedulerFixture();
  try {
    await Promise.all([f.tick(),f.tick()]); await f.tick();
    assert.deepEqual(f.sent.map(x=>x[0]),['moderator']); assert.ok(f.errors.length>=1);
    assert.match(f.sent[0][1].content,/Today is subject/);
    assert.deepEqual(f.sent[0][1].allowedMentions,{parse:[]});
    f.members.set('newmod',member('newmod',['mod'])); f.members.get('newmod').send = async p=>f.sent.push(['newmod',p]);
    await f.tick(); assert.deepEqual(f.sent.map(x=>x[0]),['moderator','newmod']);
  } finally { f.db.close(); }
});
test('no early delivery, no prior-day catch-up, missing role pauses, role removal blocks DMs', async () => {
  const f = schedulerFixture();
  try {
    f.setDate('2025-02-28T03:00:00Z'); await f.tick(); assert.equal(f.sent.length,0);
    f.setDate('2025-03-01T04:00:00Z'); await f.tick(); assert.equal(f.sent.length,0);
    f.setDate('2025-02-28T04:00:00Z'); f.setRole(null); await f.tick(); assert.equal(f.sent.length,0);
    f.setRole({id:'mod'}); f.members.get('moderator').roles.cache.clear(); await f.tick(); assert.equal(f.sent.length,0);
  } finally { f.db.close(); }
});
test('slash command schema has only self-read and staff writes, no public listing', () => {
  const json = command.toJSON(); assert.deepEqual(json.contexts,[0]);
  assert.deepEqual(json.options.map(o=>o.name),['add','me','edit','delete','setup']);
  assert.deepEqual(json.options[0].options.map(o=>o.name),['day','month']);
});
test('recipient is rechecked after membership snapshot; deleted birthdays cannot be sent', async () => {
  for (const change of ['role','birthday','departed']) {
    const f = schedulerFixture(); const original = f.guild.members.fetch;
    f.guild.members.fetch = async options => {
      if (options?.user === 'moderator') {
        if (change === 'role') f.members.get('moderator').roles.cache.clear();
        if (change === 'birthday') f.db.delete('guild','subject');
        if (change === 'departed') throw {code:10007};
      }
      return original(options);
    };
    try { await f.tick(); assert.equal(f.sent.length,0); }
    finally { f.db.close(); }
  }
});
test('a new scheduler after a database reopen suppresses successful deliveries', async () => {
  const f = schedulerFixture(); const dir = mkdtempSync(join(tmpdir(),'birthday-restart-'));
  const path = join(dir,'test.sqlite'); let db = openDatabase(path);
  const client = {guilds:{cache:new Map([['guild',f.guild]])}};
  const options = {now:()=>new Date('2025-02-28T04:00:00Z'),log:()=>{}};
  try {
    const s = db.settings('guild'); s.moderator_role='mod'; db.saveSettings('guild',s); db.add('guild','subject',29,2);
    await createScheduler(client,db,options)(); assert.equal(f.sent.length,1);
    db.close(); db = openDatabase(path);
    await createScheduler(client,db,options)(); assert.equal(f.sent.length,1);
  } finally { db.close(); f.db.close(); rmSync(dir,{recursive:true,force:true}); }
});

function channelFixture() {
  const f = schedulerFixture(); const settings = f.db.settings('guild');
  settings.reminder_channel = 'channel'; settings.reminder_days_before = 1;
  settings.reminder_time = '20:00'; f.db.saveSettings('guild', settings);
  f.setDate('2025-02-27T14:30:00Z'); // 8 PM India, before non-leap Feb 28 observation.
  f.posts = []; f.allowed = true; f.canMention = true;
  f.guild.roles.fetch = async () => ({id:'mod', mentionable:false});
  f.guild.members.fetchMe = async () => member('bot');
  f.guild.channels = {fetch:async () => ({id:'channel',guildId:'guild',type:ChannelType.GuildText,
    permissionsFor:()=>({has: flag => Array.isArray(flag) ? f.allowed : f.canMention}),
    send: async payload => f.posts.push(payload) })};
  return f;
}
test('day-before channel reminder at configured time pings only selected role; no DMs or duplicates', async () => {
  const f = channelFixture();
  try {
    f.setDate('2025-02-27T14:29:00Z'); await f.tick(); assert.equal(f.posts.length,0);
    f.setDate('2025-02-27T14:30:00Z'); await f.tick(); await f.tick();
    assert.equal(f.posts.length,1); assert.equal(f.sent.length,0);
    assert.match(f.posts[0].content,/Kal \*\*subject\*\* ka birthday/);
    assert.deepEqual(f.posts[0].allowedMentions,{parse:[],roles:['mod'],users:[],repliedUser:false});
    assert.ok(f.db.channelDelivered('guild','subject','2025-02-27'));
  } finally { f.db.close(); }
});
test('channel failures pause without DMs; missing role, deleted birthday and departed member are skipped', async () => {
  for (const scenario of ['send-permission','mention-permission','missing-role','removed','departed']) {
    const f = channelFixture();
    if(scenario==='send-permission') f.allowed=false;
    if(scenario==='mention-permission') f.canMention=false;
    if(scenario==='missing-role') f.guild.roles.fetch=async()=>null;
    if(scenario==='removed') f.db.delete('guild','subject');
    if(scenario==='departed') f.members.delete('subject');
    try { await f.tick(); assert.equal(f.posts.length,0); assert.equal(f.sent.length,0); }
    finally { f.db.close(); }
  }
});
test('day-before calendar math handles year boundary, leap day, and DST without 24-hour subtraction', () => {
  assert.deepEqual(localDaysAfter({year:2025,month:12,day:31},1),{year:2026,month:1,day:1});
  assert.deepEqual(localDaysAfter({year:2024,month:2,day:28},1),{year:2024,month:2,day:29});
  assert.deepEqual(localDaysAfter({year:2025,month:3,day:9},1),{year:2025,month:3,day:10});
});
test('time-only command persists valid times, rejects invalid input and non-admins; replies stay private', async () => {
  const db = openDatabase(':memory:'); const handler = createHandler(db);
  try {
    for (const value of ['20:00','00:00','23:59']) {
      const i = interaction(member('admin',[],true),'time',{group:'setup',time:value});
      await handler(i); privateReply(i); assert.equal(db.settings('guild').reminder_time,value);
    }
    const invalid = interaction(member('admin',[],true),'time',{group:'setup',time:'8 PM'});
    await handler(invalid); assert.match(last(invalid),/24-hour/); assert.equal(db.settings('guild').reminder_time,'23:59');
    const denied = interaction(member('mod',['mod']),'time',{group:'setup',time:'12:00'});
    await handler(denied); assert.match(last(denied),/Only a server Administrator/);
  } finally { db.close(); }
});
test('channel setup validates permission, persists day-before mode and requires administrator', async () => {
  const db = openDatabase(':memory:'); const handler = createHandler(db);
  try {
    const i = interaction(member('admin',[],true),'channel',{group:'setup'});
    i.options.getChannel = () => ({id:'channel'});
    i.guild.members.fetchMe = async()=> member('bot');
    i.guild.channels={fetch:async()=>({id:'channel',guildId:'guild',type:ChannelType.GuildText,permissionsFor:()=>({has:()=>true})})};
    await handler(i); privateReply(i); assert.equal(db.settings('guild').reminder_channel,'channel');
    assert.equal(db.settings('guild').reminder_days_before,1);
    const denied = interaction(member('normal'),'channel',{group:'setup'}); await handler(denied);
    assert.match(last(denied),/Only a server Administrator/);
  } finally { db.close(); }
});
