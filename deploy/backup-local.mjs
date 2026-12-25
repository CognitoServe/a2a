/**
 * Encrypted backup of A2A on this Windows computer (PR-01): personal history, session key, credential, queue and
 * settings, and with `--server <container>` the local server's database. Run it before every update.
 *
 *   node deploy/backup-local.mjs create  [--root <data folder>] [--out <backups folder>] [--server <database container>]
 *   node deploy/backup-local.mjs verify  <backup folder>
 *   node deploy/backup-local.mjs restore <backup folder> <new folder>
 *
 * Every file is encrypted (AES-256-GCM) with a key made for this backup, and that key is protected by Windows for this
 * account only (DPAPI): the backup opens on this computer, for this person. The folder is owner-only before anything is
 * written. Nothing readable touches the disk: the history is copied in its own encrypted form, and the database dump goes
 * from the container straight into the cipher. `restore` only ever writes into a new folder. Prints no paths of content.
 * Needs the built reporter (`npm --prefix reporter run build`), or the installed app's (`A2A_REPORTER_DIST`).
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DIST = process.env.A2A_REPORTER_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'reporter', 'dist', 'src');
const load = (name) => import(pathToFileURL(join(DIST, name)).href);

const KEY_FILE = 'backup-key.dpapi';
const MANIFEST = 'manifest.sealed';
const HISTORY = 'personal/history.db';
/** Before schema 6 history texts were encrypted with a known key (WE-01): such a file must not be kept as it is. */
const FIRST_SAFE_SCHEMA = 6;
/** The folders the reporter owns. Files of the running process, and unfinished ones, are left out. */
const FOLDERS = ['personal', 'reporter', 'queue', 'session-key'];
const SKIP = /^(ipc-secret|viewer\.json|live\.json|history\.db-(journal|wal|shm))$|\.tmp$/;

const fail = (message) => {
  throw new Error(message);
};

function seal(key, name, bytes) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(name));
  const text = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), text]);
}

function unseal(key, name, sealed) {
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(name));
  decipher.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
}

/** Files below `folder`, as names relative to `root` with `/`. Links are never followed. */
function filesIn(root, folder) {
  const path = join(root, folder);
  if (!existsSync(path)) return [];
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const name = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === 'tmp' ? [] : filesIn(root, name);
    return entry.isFile() && !SKIP.test(entry.name) ? [name] : [];
  });
}

/** A consistent copy of the history while the reporter may be writing to it; texts stay encrypted as they are. */
async function historyCopy(root) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(root, HISTORY), { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 10000');
    const schema = Number(Buffer.from(db.prepare("SELECT v FROM meta WHERE k = 'schema'").get()?.v ?? '0').toString());
    if (!(schema >= FIRST_SAFE_SCHEMA)) fail('the history is in an old format that anyone can read; start the current A2A once, then back up');
    const { restrictDirectory } = (await load('key-store-windows.js')).windowsProtection;
    const work = join(tmpdir(), `a2a-backup-${randomBytes(8).toString('hex')}`);
    mkdirSync(work);
    try {
      if (!restrictDirectory(work)) fail('the working folder could not be limited to this account');
      db.prepare('VACUUM INTO ?').run(join(work, 'copy.db'));
      return readFileSync(join(work, 'copy.db'));
    } finally {
      rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  } finally {
    db.close();
  }
}

export async function create({ root = join(homedir(), '.a2a'), out = join(homedir(), '.a2a-backups'), server } = {}) {
  if (!isAbsolute(root) || !isAbsolute(out)) fail('folders must be absolute paths');
  const { windowsProtection } = await load('key-store-windows.js');
  const { dpapiProtector } = await load('personal-key.js');
  // Beside its folders A2A keeps a few settings files (notifications).
  const settings = existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.json')).map((e) => e.name) : [];
  const names = [...settings, ...FOLDERS.flatMap((folder) => filesIn(root, folder))];
  if (names.length === 0 && server === undefined) fail('nothing to back up');
  mkdirSync(out, { recursive: true });
  const folder = join(out, `a2a-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}-${randomBytes(2).toString('hex')}`);
  mkdirSync(folder);
  const key = randomBytes(32);
  try {
    if (!windowsProtection.restrictDirectory(folder)) fail('the backup folder could not be limited to this account');
    const protectedKey = (await dpapiProtector.protect(key)) ?? fail('Windows did not protect the backup key');
    writeFileSync(join(folder, KEY_FILE), `${protectedKey}\n`, { flag: 'wx' });
    const manifest = [];
    const add = (name, bytes) => {
      const file = `${String(manifest.length).padStart(5, '0')}.sealed`;
      writeFileSync(join(folder, file), seal(key, name, bytes), { flag: 'wx' });
      manifest.push({ file, name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    };
    for (const name of names) {
      let bytes;
      try {
        bytes = name === HISTORY ? await historyCopy(root) : readFileSync(join(root, name));
      } catch (error) {
        // An event that was delivered meanwhile is gone from the queue; anything else must be there.
        if (error.code === 'ENOENT' && name.startsWith('queue/')) continue;
        throw error;
      }
      add(name, bytes);
    }
    if (server !== undefined) {
      if (!/^[A-Za-z0-9_.-]{1,64}$/.test(server)) fail('invalid container name');
      const dump = spawnSync('docker', ['exec', server, 'pg_dump', '-U', 'postgres', '-Fc', 'a2a'], { maxBuffer: 2 ** 31 - 1, windowsHide: true });
      if (dump.status !== 0 || dump.stdout.subarray(0, 5).toString() !== 'PGDMP') fail('the database could not be read');
      add('server/a2a.dump', dump.stdout);
    }
    writeFileSync(join(folder, MANIFEST), seal(key, MANIFEST, Buffer.from(JSON.stringify({ backup_version: 1, files: manifest }))), { flag: 'wx' });
  } catch (error) {
    rmSync(folder, { recursive: true, force: true }); // made above, by this call
    throw error;
  } finally {
    key.fill(0);
  }
  return { folder, ...(await verify(folder)) };
}

/** Opens every file with the protected key and compares it with the manifest; `each` gets the readable bytes. */
async function check(folder, each) {
  const { windowsProtection } = await load('key-store-windows.js');
  const { dpapiProtector } = await load('personal-key.js');
  if (!lstatSync(folder).isDirectory()) fail('not a backup folder');
  const present = readdirSync(folder);
  if (windowsProtection.verifyAll(folder, [join(folder, KEY_FILE), join(folder, MANIFEST)]) !== 'ok') fail('the backup folder is open to other accounts');
  const key = (await dpapiProtector.unprotect(readFileSync(join(folder, KEY_FILE), 'utf8').trim())) ?? fail('Windows did not release the backup key (another account or computer?)');
  try {
    const { backup_version: version, files } = JSON.parse(unseal(key, MANIFEST, readFileSync(join(folder, MANIFEST))));
    if (version !== 1 || files.length + 2 !== present.length) fail('the backup is incomplete');
    for (const { file, name, bytes, sha256 } of files) {
      const plain = unseal(key, name, readFileSync(join(folder, file)));
      if (plain.length !== bytes || createHash('sha256').update(plain).digest('hex') !== sha256) fail('a file differs from the manifest');
      each?.(name, plain);
    }
    return { files: files.length, bytes: files.reduce((sum, f) => sum + f.bytes, 0), server: files.some((f) => f.name.startsWith('server/')) };
  } finally {
    key.fill(0);
  }
}

export const verify = (folder) => check(folder);

export async function restore(folder, target) {
  if (!isAbsolute(target) || existsSync(target)) fail('restore needs a new folder (absolute path); nothing is ever overwritten');
  const { windowsProtection } = await load('key-store-windows.js');
  await check(folder); // everything opens before anything is written
  mkdirSync(target);
  if (!windowsProtection.restrictDirectory(target)) fail('the new folder could not be limited to this account');
  for (const name of FOLDERS) {
    // The reporter wants each of its folders limited by itself, not through the parent.
    mkdirSync(join(target, name));
    if (!windowsProtection.restrictDirectory(join(target, name))) fail('a new folder could not be limited to this account');
  }
  return check(folder, (name, bytes) => {
    const path = resolve(target, name);
    if (!path.startsWith(resolve(target) + sep)) fail('unexpected file name');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes, { flag: 'wx' });
  });
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const [command, ...rest] = process.argv.slice(2);
  try {
    if (command === 'create' && rest.length % 2 === 0) {
      const options = {};
      for (let i = 0; i < rest.length; i += 2) {
        if (!['--root', '--out', '--server'].includes(rest[i])) fail('unknown option');
        options[rest[i].slice(2)] = rest[i + 1];
      }
      const made = await create(options);
      console.log(`Backup made and checked: ${basename(made.folder)}, ${made.files} files, ${made.bytes} bytes${made.server ? ', server database included' : ''}.`);
    } else if (command === 'verify' && rest.length === 1) {
      const found = await verify(resolve(rest[0]));
      console.log(`Backup is complete, encrypted and limited to this account: ${found.files} files.`);
    } else if (command === 'restore' && rest.length === 2) {
      const done = await restore(resolve(rest[0]), rest[1]);
      console.log(`Restored ${done.files} files into the new folder.`);
    } else fail('usage: backup-local.mjs create [--root ..] [--out ..] [--server ..] | verify <folder> | restore <folder> <new folder>');
  } catch (error) {
    console.error(`a2a-backup: ${error.message}`);
    process.exitCode = 1;
  }
}
