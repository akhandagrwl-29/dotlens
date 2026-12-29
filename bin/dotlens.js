#!/usr/bin/env node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { startServer } from '../src/server.js';

const HELP = `
dotlens - see what is in your .claude folder

  dotlens                 open your ~/.claude folder
  dotlens --demo          try it with made-up sample data
  dotlens --dir <folder>  look at another .claude folder, such as a project's

Options
  --port <number>   port to start from (default 4777)
  --no-open         do not open the browser
  -v, --version     show the version
  -h, --help        show this help

It runs only on this machine, never changes your files and never goes online.
`;

async function main() {
  let args;
  try {
    args = parseArgs({
      options: {
        dir: { type: 'string' }, port: { type: 'string' }, demo: { type: 'boolean' }, 'no-open': { type: 'boolean' },
        version: { type: 'boolean', short: 'v' }, help: { type: 'boolean', short: 'h' },
      },
    }).values;
  } catch (e) {
    console.error(`${e.message}\n${HELP}`);
    return 1;
  }
  if (args.help) return void console.log(HELP);
  if (args.version) {
    const pkg = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8'));
    return void console.log(pkg.version);
  }
  const port = args.port === undefined ? 4777 : Number(args.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error('--port needs a number from 0 to 65535.');
    return 1;
  }

  // Claude Code keeps ~/.claude.json next to the folder, or inside it when CLAUDE_CONFIG_DIR is set.
  const moved = process.env.CLAUDE_CONFIG_DIR;
  let root = path.resolve(args.dir ?? moved ?? path.join(os.homedir(), '.claude'));
  const inside = path.join(root, '.claude.json');
  let stateFile = (await fs.stat(inside).catch(() => null)) ? inside : path.join(path.dirname(root), '.claude.json');
  let cleanUp = null;
  if (args.demo) {
    const { makeDemo } = await import('../src/demo.js');
    const made = await makeDemo();
    root = made.root;
    stateFile = made.stateFile;
    cleanUp = made.remove;
  }
  const st = await fs.stat(root).catch(() => null);
  if (!st?.isDirectory()) {
    console.error(`There is no folder at ${root}.\nIf Claude Code keeps it somewhere else, add --dir <folder>. To look around first, run dotlens --demo.`);
    return 1;
  }

  const app = await startServer({ root, stateFile, port, demo: !!args.demo });
  console.log(`\n  dotlens is showing ${args.demo ? 'made-up sample data' : root}\n\n  ${app.url}\n\n  Only this machine can open it. Press Ctrl+C to stop.\n`);
  if (!args['no-open']) openBrowser(app.url);

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await app.close();
    await app.ready.catch(() => {});
    await cleanUp?.();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('SIGHUP', stop); // The terminal window was closed.
}

function openBrowser(url) {
  const [cmd, ...rest] = process.platform === 'darwin' ? ['open', url] : process.platform === 'win32' ? ['rundll32', 'url.dll,FileProtocolHandler', url] : ['xdg-open', url];
  const child = spawn(cmd, rest, { stdio: 'ignore', detached: true });
  child.on('error', () => {}); // The address is printed, so a missing opener is fine.
  child.unref();
}

main().then((code) => { if (code) process.exitCode = code; }, (e) => {
  console.error(`dotlens could not start: ${e.message}`);
  process.exitCode = 1;
});
