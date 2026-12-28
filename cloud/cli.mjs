import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
const child=spawn(process.execPath,[resolve('node_modules/wrangler/bin/wrangler.js'),...process.argv.slice(2)],{
  stdio:'inherit',windowsHide:true,env:{...process.env,XDG_CONFIG_HOME:resolve('.wrangler/auth'),
    WRANGLER_LOG_PATH:resolve('.wrangler/logs/cli.log'),WRANGLER_SEND_METRICS:'false'}
});
child.on('exit',code=>{process.exitCode=code??1;});
child.on('error',()=>{console.error('Could not start Wrangler.');process.exitCode=1;});
