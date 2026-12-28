import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker, { handleCommand, sendReminders, localClock, tomorrow } from '../cloud/worker.js';

function fixture() {
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../cloud/schema.sql',import.meta.url),'utf8'));
  const env={GUILD_ID:'guild',APPLICATION_ID:'app',DISCORD_TOKEN:'test-only',DB:{
    prepare(sql) { return {bind(...values) {const p=sqlite.prepare(sql);return {
      async first(){return p.get(...values)||null;},async all(){return {results:p.all(...values)};},
      async run(){return {meta:{changes:p.run(...values).changes}};}
    };}};}
  }};
  sqlite.prepare('INSERT INTO settings (guild_id,moderator_role,reminder_channel) VALUES (?,?,?)').run('guild','role','channel');
  const posts=[], members=new Map([
    ['admin',{user:{id:'admin'},roles:[]}],['ordinary',{user:{id:'ordinary'},roles:[]}],
    ['staff',{user:{id:'staff'},roles:['role']}],['subject',{user:{id:'subject',username:'Subject'},roles:[]}],
    ['app',{user:{id:'app',bot:true},roles:[]}]
  ]);
  const original=globalThis.fetch;
  globalThis.fetch=async (input,options={})=>{
    const path=new URL(input).pathname.replace('/api/v10','');
    if (path==='/guilds/guild') return Response.json({id:'guild',owner_id:'admin'});
    if (path==='/guilds/guild/roles') return Response.json([{id:'guild',permissions:'134144'},{id:'role',permissions:'0',mentionable:false}]);
    if (path==='/channels/channel' && (!options.method || options.method==='GET')) return Response.json({id:'channel',guild_id:'guild',type:0,permission_overwrites:[]});
    if (path.startsWith('/guilds/guild/members/')) {
      const m=members.get(path.split('/').at(-1));return m?Response.json(m):Response.json({}, {status:404});
    }
    if (path==='/channels/channel/messages') {posts.push(JSON.parse(options.body));return Response.json({id:'message'});}
    if (path.startsWith('/webhooks/')) {posts.push(JSON.parse(options.body));return Response.json({id:'private-response'});}
    throw new Error('Unexpected mocked API route');
  };
  return {env,sqlite,posts,members,close(){globalThis.fetch=original;sqlite.close();}};
}
function interaction(user,sub,options=[],group=false) {
  const command={type:1,name:sub,options:options.map(([name,value])=>({name,value}))};
  return {type:2,guild_id:'guild',application_id:'app',member:{user:{id:user}},data:{name:'birthday',options:[group?{name:'setup',type:2,options:[command]}:command]}};
}
test('cloud self registration is unique, staff gates apply, time persists and no year is stored',async()=>{
  const f=fixture();
  try {
    assert.match((await handleCommand(interaction('ordinary','add',[['day',29],['month',2]]),f.env)).content,/saved/);
    assert.match((await handleCommand(interaction('ordinary','add',[['day',1],['month',1]]),f.env)).content,/already/);
    assert.match((await handleCommand(interaction('ordinary','edit',[['member','ordinary'],['day',1],['month',1]]),f.env)).content,/Only/);
    assert.match((await handleCommand(interaction('ordinary','time',[['time','21:30']],true),f.env)).content,/Only/);
    assert.match((await handleCommand(interaction('admin','time',[['time','21:30']],true),f.env)).content,/21:30/);
    assert.equal(f.sqlite.prepare('SELECT reminder_time FROM settings').get().reminder_time,'21:30');
    assert.match((await handleCommand(interaction('admin','time',[['time','25:00']],true),f.env)).content,/24-hour/);
    assert.match((await handleCommand(interaction('ordinary','add',[['day',31],['month',4]]),f.env)).content,/Invalid/);
    assert.match((await handleCommand(interaction('ordinary','me'),f.env)).content,/29\/2/);
    assert.deepEqual(f.sqlite.prepare('PRAGMA table_info(birthdays)').all().map(c=>c.name),['guild_id','user_id','day','month']);
  } finally {f.close();}
});
test('cloud delete confirmations survive request boundaries, bind actor, expire and recheck staff access',async()=>{
  const f=fixture();
  f.sqlite.prepare('INSERT INTO birthdays VALUES (?,?,?,?)').run('guild','subject',1,1);
  try {
    const response=await handleCommand(interaction('staff','delete',[['member','subject']]),f.env);
    const custom_id=response.components[0].components[0].custom_id;
    const click=user=>({type:3,guild_id:'guild',member:{user:{id:user}},data:{custom_id}});
    assert.match((await handleCommand(click('admin'),f.env)).content,/Only the staff/);
    f.members.get('staff').roles=[];assert.match((await handleCommand(click('staff'),f.env)).content,/no longer/);
    f.members.get('staff').roles=['role'];assert.match((await handleCommand(click('staff'),f.env)).content,/deleted/);
    assert.match((await handleCommand(click('staff'),f.env)).content,/expired/);
  } finally {f.close();}
});
test('cloud cron posts day-before role mention at selected time once, with no DMs and no previous-day catch-up',async()=>{
  const f=fixture();f.sqlite.prepare('INSERT INTO birthdays VALUES (?,?,?,?)').run('guild','subject',29,2);
  try {
    await sendReminders(f.env,()=>new Date('2025-02-27T14:29:00Z'));assert.equal(f.posts.length,0);
    await sendReminders(f.env,()=>new Date('2025-02-27T14:30:00Z'));assert.equal(f.posts.length,1);
    await sendReminders(f.env,()=>new Date('2025-02-27T14:30:00Z'));assert.equal(f.posts.length,1);
    assert.deepEqual(f.posts[0].allowed_mentions,{parse:[],roles:['role'],users:[],replied_user:false});
    assert.match(f.posts[0].content,/Kal \*\*Subject\*\*/);
    await sendReminders(f.env,()=>new Date('2025-02-28T14:30:00Z'));assert.equal(f.posts.length,1);
  }finally{f.close();}
});
test('cloud cron skips departed users and concurrent scheduler lease',async()=>{
  const f=fixture();f.sqlite.prepare('INSERT INTO birthdays VALUES (?,?,?,?)').run('guild','departed',1,1);
  try {
    await sendReminders(f.env,()=>new Date('2025-12-31T14:30:00Z'));assert.equal(f.posts.length,0);
    f.sqlite.prepare('INSERT INTO leases VALUES (?,?,?)').run('guild','other',Date.now()+60000);
    await sendReminders(f.env,()=>new Date('2025-12-31T14:30:00Z'));assert.equal(f.posts.length,0);
    assert.deepEqual(tomorrow(localClock(new Date('2025-12-31T14:30:00Z'),'Asia/Kolkata')),{year:2026,month:1,day:1});
  }finally{f.close();}
});
test('cloud endpoint validates Discord signatures, PINGs, rejects unsigned data, defers every command privately',async()=>{
  const f=fixture();
  try {
    const keys=await crypto.subtle.generateKey('Ed25519',true,['sign','verify']);
    f.env.DISCORD_PUBLIC_KEY=Buffer.from(await crypto.subtle.exportKey('raw',keys.publicKey)).toString('hex');
    const signed=async payload=>{
      const body=JSON.stringify(payload),timestamp=String(Math.floor(Date.now()/1000));
      const signature=Buffer.from(await crypto.subtle.sign('Ed25519',keys.privateKey,new TextEncoder().encode(timestamp+body))).toString('hex');
      return new Request('https://test/interactions',{method:'POST',body,headers:{'x-signature-ed25519':signature,'x-signature-timestamp':timestamp}});
    };
    const jobs=[],ctx={waitUntil:p=>jobs.push(p)};
    assert.equal((await worker.fetch(new Request('https://test/interactions',{method:'POST',body:'{}'}),f.env,ctx)).status,401);
    assert.deepEqual(await (await worker.fetch(await signed({type:1}),f.env,ctx)).json(),{type:1});
    const i=interaction('ordinary','me');i.token='test-only';
    assert.deepEqual(await (await worker.fetch(await signed(i),f.env,ctx)).json(),{type:5,data:{flags:64}});
    await Promise.all(jobs);assert.match(f.posts[0].content,/Use \/birthday add/);
  }finally{f.close();}
});
