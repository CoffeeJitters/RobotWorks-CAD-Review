import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url));
const log=fs.openSync(path.join(root,'desktop-server.log'),'a');
const p=spawn(process.execPath,[path.join(root,'server.mjs')],{cwd:root,windowsHide:true,detached:true,stdio:['ignore',log,log],shell:false});
p.on('error',e=>{fs.appendFileSync(path.join(root,'desktop-server.log'),String(e)+'\n');process.exitCode=1});
p.unref();fs.closeSync(log);
