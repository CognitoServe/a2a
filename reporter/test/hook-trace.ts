/**
 * Test-only preload (`node --import <this> hook-main.js ...`): records every file-system and child-process
 * call the process makes, one line per call (`fs <function> <path>` / `cp <function>`), to the file named by
 * A2A_HOOK_TRACE. Used to show that the hook never touches the key store or the queue and spawns nothing.
 */
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const target = process.env['A2A_HOOK_TRACE'];
if (target !== undefined) {
  // Written through a descriptor opened before patching, with a guard, so logging never traces itself.
  const fd = fs.openSync(target, 'a');
  const write = fs.writeSync.bind(fs);
  let logging = false;
  const log = (line: string) => {
    if (!logging) {
      logging = true;
      try {
        write(fd, `${line}\n`);
      } finally {
        logging = false;
      }
    }
  };
  const fsNames = [
    'openSync', 'readFileSync', 'readdirSync', 'lstatSync', 'statSync', 'existsSync', 'mkdirSync', 'writeFileSync',
    'renameSync', 'linkSync', 'unlinkSync', 'rmSync', 'appendFileSync', 'open', 'readFile', 'readdir', 'stat',
    'lstat', 'writeFile', 'mkdir', 'createReadStream', 'createWriteStream',
  ] as const;
  const fsTable = fs as unknown as Record<string, (...args: unknown[]) => unknown>;
  for (const name of fsNames) {
    const original = fsTable[name];
    if (typeof original === 'function') {
      fsTable[name] = function traced(this: unknown, ...args: unknown[]) {
        log(`fs ${name} ${String(args[0])}`);
        return original.apply(this, args);
      };
    }
  }
  const cpTable = childProcess as unknown as Record<string, (...args: unknown[]) => unknown>;
  for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const) {
    const original = cpTable[name];
    if (typeof original === 'function') {
      cpTable[name] = function traced(this: unknown, ...args: unknown[]) {
        log(`cp ${name}`);
        return original.apply(this, args);
      };
    }
  }
  syncBuiltinESMExports();
}
