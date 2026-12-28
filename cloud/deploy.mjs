// Run from cloud/: npm run deploy. Wrangler must already be authenticated.
// Never prints credentials, SQL data, or complete Discord/Cloudflare errors.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const execute = promisify(execFile);
const cli = resolve('node_modules/wrangler/bin/wrangler.js');
const cliEnv={...process.env,XDG_CONFIG_HOME:resolve('.wrangler/auth'),WRANGLER_LOG_PATH:resolve('.wrangler/logs/deploy.log'),WRANGLER_SEND_METRICS:'false'};
async function wrangler(args, input) {
  if (input !== undefined) {
    const { spawn } = await import('node:child_process');
    return new Promise((resolve,reject)=>{
      const child=spawn(process.execPath,[cli,...args],{env:cliEnv,windowsHide:true,stdio:['pipe','pipe','pipe']});
      let output=''; child.stdout.on('data',d=>output+=d); child.stderr.resume();
      child.on('error',()=>reject(new Error('Wrangler command could not start.')));
      child.on('close',code=>code===0?resolve(output):reject(new Error('Wrangler operation failed; no credentials or data printed.')));
      child.stdin.end(input);
    });
  }
  try { const result=await execute(process.execPath,[cli,...args],{env:cliEnv,windowsHide:true,maxBuffer:8*1024*1024});return result.stdout; }
  catch { throw new Error('Wrangler operation failed. Verify login and free Workers/D1 access.'); }
}
async function discord(path,method='GET',body) {
  const r=await fetch('https://discord.com/api/v10'+path,{method,headers:{Authorization:'Bot '+process.env.DISCORD_TOKEN,'Content-Type':'application/json'},
    ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(20000)});
  if(!r.ok) {
    const error=await r.json().catch(()=>null);
    const kind=path==='/applications/@me'?'interaction endpoint':path.endsWith('/commands')?'command registration':'application lookup';
    const fields=Object.entries(error?.errors??{}).flatMap(([field,entry])=>
      (entry?._errors??[]).map(item=>`${field}: ${item.code}`));
    throw new Error(`Discord ${kind} failed (HTTP ${r.status}, API ${error?.code??'unknown'}${fields.length ? `, ${fields.join(', ')}` : ''}).`);
  }
  return r.status===204?null:r.json();
}
const quote=v=>v===null?'NULL':typeof v==='number'?String(v):`'${String(v).replaceAll("'","''")}'`;
const seedPath=resolve('.wrangler/migration-data.sql');
try {
  if(!process.env.DISCORD_TOKEN)throw new Error('Set the bot token in ../.env first.');
  const application=await discord('/oauth2/applications/@me');
  if(application.id!==process.env.DISCORD_CLIENT_ID || !application.verify_key)throw new Error('Unexpected application; deployment stopped.');
  if (application.interactions_endpoint_url?.startsWith('https://janamdin-tvt.'))
    throw new Error('Cloud endpoint is already active. Use a code-only Wrangler deploy; do not import a stale local database.');
  await wrangler(['whoami']);
  const config=JSON.parse(readFileSync('wrangler.jsonc','utf8'));
  config.vars.GUILD_ID=process.env.DISCORD_GUILD_ID;
  config.vars.APPLICATION_ID=application.id;
  if (!/^\d{17,20}$/.test(config.vars.GUILD_ID ?? '')) throw new Error('Set DISCORD_GUILD_ID in ../.env.');
  let databases=JSON.parse(await wrangler(['d1','list','--json']));
  let database=databases.find(d=>d.name==='janamdin-tvt');
  if(!database) {
    console.log('Creating free D1 database.');
    await wrangler(['d1','create','janamdin-tvt']);
    databases=JSON.parse(await wrangler(['d1','list','--json']));
    database=databases.find(d=>d.name==='janamdin-tvt');
  }
  if(!database?.uuid)throw new Error('Could not resolve the database ID.');
  config.d1_databases[0].database_id=database.uuid;
  writeFileSync('wrangler.jsonc',JSON.stringify(config,null,2)+'\n');
  await wrangler(['d1','execute','janamdin-tvt','--remote','--file','schema.sql','--yes']);
  // Snapshot while local scheduler is still available. Actual cutover must stop the
  // local process before importing/activating cloud delivery to prevent two senders.
  if(process.env.JANAMDIN_LOCAL_STOPPED!=='yes')throw new Error('Cloud resources ready. Stop the local bot, then rerun with JANAMDIN_LOCAL_STOPPED=yes for cutover.');
  const localPath=resolve('..',process.env.DATABASE_PATH||'./data/birthdays.sqlite');
  const local=new DatabaseSync(localPath,{readOnly:true});
  // Before first successful cutover, local data remains authoritative, including
  // deletions made while an earlier deployment was blocked.
  const lines=[`DELETE FROM birthdays WHERE guild_id=${quote(config.vars.GUILD_ID)};`];
  for(const [table,columns] of [
    ['settings',['guild_id','moderator_role','manager_roles','timezone','reminder_time','reminder_channel','reminder_days_before']],
    ['birthdays',['guild_id','user_id','day','month']],
    ['channel_deliveries',['guild_id','user_id','local_date']]
  ]) {
    for(const row of local.prepare(`SELECT ${columns.join(',')} FROM ${table} WHERE guild_id=?`).all(config.vars.GUILD_ID))
      lines.push(`INSERT OR ${table==='channel_deliveries'?'IGNORE':'REPLACE'} INTO ${table} (${columns.join(',')}) VALUES (${columns.map(c=>quote(row[c])).join(',')});`);
  }
  local.close(); mkdirSync('.wrangler',{recursive:true});
  if(lines.length) {writeFileSync(seedPath,lines.join('\n'));await wrangler(['d1','execute','janamdin-tvt','--remote','--file',seedPath,'--yes']);}
  console.log('Existing settings, birthdays and delivery state migrated without printing them.');
  const output=await wrangler(['deploy']);
  const url=output.match(/https:\/\/janamdin-tvt\.[a-zA-Z0-9-]+\.workers\.dev/)?.[0];
  if(!url)throw new Error('Worker deployed, but its workers.dev URL could not be determined.');
  await wrangler(['secret','bulk'],JSON.stringify({DISCORD_TOKEN:process.env.DISCORD_TOKEN,DISCORD_PUBLIC_KEY:application.verify_key}));
  const health=await fetch(url+'/health');
  if(!health.ok)throw new Error('Cloud health check failed; Discord endpoint unchanged.');
  const {command}=await import('../src/commands.js');
  await discord(`/applications/${application.id}/guilds/${config.vars.GUILD_ID}/commands`,'POST',command.toJSON());
  // Discord verifies the signature handshake before accepting the endpoint.
  await discord('/applications/@me','PATCH',{interactions_endpoint_url:url+'/interactions'});
  writeFileSync('deployment.json',JSON.stringify({url,interactions_endpoint:url+'/interactions',previous_endpoint:application.interactions_endpoint_url||null},null,2));
  console.log('Cloud deployment complete: '+url);
  console.log('Discord interaction endpoint verified and enabled. Cron propagation can take up to 15 minutes.');
}catch(error){console.error(error instanceof Error?error.message:'Cloud deployment failed.');process.exitCode=1;}
finally{try{rmSync(seedPath,{force:true});}catch{}}
