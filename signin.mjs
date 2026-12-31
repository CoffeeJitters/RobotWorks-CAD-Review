import {findCodex} from './agent.mjs';import {spawn} from 'node:child_process';
const bin=findCodex();if(!bin){console.error('Official Codex CLI not found');process.exit(1)}
console.log('Sign into official Codex CLI with your ChatGPT account. Do not use an API key. The app never collects passwords/tokens. This launches no model inference.');
const p=spawn(bin,['login'],{stdio:'inherit',shell:false,windowsHide:false});p.on('exit',n=>process.exitCode=n||0);

