/**
 * Repository and branch labels (D-040): a person may give a folder a name with `a2a.js label`; sessions working in
 * that folder then carry the name, and, if chosen, the current branch.
 *
 * - Opt-in: without a labels file the hook reads nothing new.
 * - The folder of a session (`cwd`) is only compared here, in the hook's memory. It is never stored, logged or passed on.
 * - The labels file is the only place a path is kept, because the person entered it; it lies in the owner-only
 *   reporter folder and is never sent.
 * - The branch comes from the labelled folder's own `.git/HEAD`; no Git program is started. A folder with another
 *   repository in between gives no branch, rather than a wrong one.
 * - Nothing on another computer is opened: a pointer to `\\server\share` in a repository would send it the user's
 *   Windows sign-in.
 * - Every failure means "no label"; nothing here throws.
 */

import { closeSync, fstatSync, lstatSync, openSync, readSync, statSync } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';

import { REPORTER_DIRECTORY_NAME } from './ipc.js';
import { isBranchName, isRepositoryLabel } from './validate.js';

export const LABELS_FILE_NAME = 'labels.json';
export const MAX_LABELS = 200;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_PATH_LENGTH = 4_096;
const MAX_HEAD_BYTES = 256;
const MAX_POINTER_BYTES = 1_024;
const MAX_DEPTH = 64;
/** The event is sent without a branch when the disk takes longer. */
const BRANCH_TIMEOUT_MS = 250;

export interface FolderLabel {
  readonly folder: string;
  readonly repository: string;
  /** Whether the current branch is shared too. */
  readonly branch: boolean;
}

/** What an event carries. */
export interface EventLabels {
  readonly repository?: string;
  readonly branch?: string;
}

/** An absolute path in one spelling, or `undefined`. `\\?\C:\x` is `C:\x`. */
export function normalizeFolder(path: unknown): string | undefined {
  if (typeof path !== 'string' || path.length > MAX_PATH_LENGTH || path.includes('\0')) return undefined;
  const plain = path.replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, '');
  return isAbsolute(plain) ? resolve(plain) : undefined;
}

export const isNetworkPath = (path: string): boolean => /^[\\/]{2}/.test(path);

/** Windows paths are compared without regard to case. */
const comparable = (path: string) => (process.platform === 'win32' ? path.toLowerCase() : path);
export const samePath = (a: string, b: string): boolean => comparable(a) === comparable(b);

function contains(folder: string, path: string): boolean {
  const [outer, inner] = [comparable(folder), comparable(path)];
  return inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep);
}

/** The labels of this device; none if the file is missing, `undefined` if it cannot be understood. */
export function readLabels(root: string): FolderLabel[] | undefined {
  try {
    const path = join(root, REPORTER_DIRECTORY_NAME, LABELS_FILE_NAME);
    const stats = lstatSync(path, { throwIfNoEntry: false });
    if (stats === undefined) return [];
    if (!stats.isFile()) return undefined;
    const fd = openSync(path, 'r');
    let text: string;
    try {
      const size = fstatSync(fd).size;
      if (size > MAX_FILE_BYTES) return undefined;
      const buffer = Buffer.alloc(size);
      text = buffer.toString('utf8', 0, readSync(fd, buffer, 0, size, 0));
    } finally {
      closeSync(fd);
    }
    const value = JSON.parse(text) as { version?: unknown; labels?: unknown } | null;
    if (value?.version !== 1 || !Array.isArray(value.labels) || value.labels.length > MAX_LABELS) return undefined;
    const labels: FolderLabel[] = [];
    for (const item of value.labels as (Partial<Record<keyof FolderLabel, unknown>> | null)[]) {
      const folder = normalizeFolder(item?.folder);
      if (folder === undefined || !isRepositoryLabel(item?.repository) || typeof item.branch !== 'boolean') return undefined;
      labels.push({ folder, repository: item.repository, branch: item.branch });
    }
    return labels;
  } catch {
    return undefined;
  }
}

export const serializeLabels = (labels: readonly FolderLabel[]): string => `${JSON.stringify({ version: 1, labels }, null, 2)}\n`;

/** The labels after giving `folder` a name, or taking it away (`null`). Throws an `Error` that says what is wrong. */
export function changeLabel(labels: readonly FolderLabel[], given: string, to: { readonly repository: unknown; readonly branch: boolean } | null): FolderLabel[] {
  const folder = normalizeFolder(given);
  if (folder === undefined || isNetworkPath(folder)) throw new Error('the folder must be on this computer');
  const others = labels.filter((l) => !samePath(l.folder, folder));
  if (to === null) return others;
  if (!isRepositoryLabel(to.repository)) throw new Error('a label has 1 to 40 characters, no slashes and no invisible characters');
  if (!(statSync(folder, { throwIfNoEntry: false })?.isDirectory() ?? false)) throw new Error('that folder does not exist');
  if (others.length >= MAX_LABELS) throw new Error(`at most ${MAX_LABELS} folders can have a label`);
  return [...others, { folder, repository: to.repository, branch: to.branch }];
}

/** The labels for an event of a session whose hook payload is `payload`. Reads `cwd` only if any folder is labelled. */
export async function labelsFor(root: string, payload: object): Promise<EventLabels> {
  try {
    const labels = readLabels(root);
    if (labels === undefined || labels.length === 0) return {};
    const cwd = normalizeFolder(Object.getOwnPropertyDescriptor(payload, 'cwd')?.value);
    if (cwd === undefined) return {};
    // The closest labelled folder wins.
    const label = labels.filter((l) => contains(l.folder, cwd)).sort((a, b) => b.folder.length - a.folder.length)[0];
    if (label === undefined) return {};
    const branch = label.branch ? await withinTime(currentBranch(label.folder, cwd)) : undefined;
    return { repository: label.repository, ...(branch === undefined ? {} : { branch }) };
  } catch {
    return {};
  }
}

function withinTime(work: Promise<string | undefined>): Promise<string | undefined> {
  return new Promise((done) => {
    const timer = setTimeout(() => done(undefined), BRANCH_TIMEOUT_MS);
    work.then(done, () => done(undefined)).finally(() => clearTimeout(timer));
  });
}

/** The branch checked out in `folder`, unless `cwd` lies in another repository inside it. */
async function currentBranch(folder: string, cwd: string): Promise<string | undefined> {
  if (isNetworkPath(folder)) return undefined;
  let depth = 0;
  for (let path = cwd; !samePath(path, folder); path = dirname(path)) {
    if (++depth > MAX_DEPTH || (await kindOf(join(path, '.git'))) !== 'missing') return undefined;
  }
  let directory = join(folder, '.git');
  const kind = await kindOf(directory);
  if (kind === 'file') {
    // A worktree or submodule: `gitdir: <path>`.
    const target = /^gitdir: ([^\r\n]+)\r?\n?$/.exec((await readSmall(directory, MAX_POINTER_BYTES)) ?? '')?.[1];
    if (target === undefined) return undefined;
    directory = resolve(folder, target);
    if (isNetworkPath(directory)) return undefined;
  } else if (kind !== 'directory') {
    return undefined;
  }
  const head = join(directory, 'HEAD');
  if ((await kindOf(head)) !== 'file') return undefined;
  const branch = /^ref: refs\/heads\/([^\r\n]+)\r?\n?$/.exec((await readSmall(head, MAX_HEAD_BYTES)) ?? '')?.[1];
  return isBranchName(branch) ? branch : undefined;
}

async function kindOf(path: string): Promise<'missing' | 'file' | 'directory' | 'other'> {
  try {
    const stats = await lstat(path);
    return stats.isFile() ? 'file' : stats.isDirectory() ? 'directory' : 'other';
  } catch (error) {
    return (error as { code?: unknown } | null)?.code === 'ENOENT' ? 'missing' : 'other';
  }
}

/** The text of a file of fewer than `limit` bytes. */
async function readSmall(path: string, limit: number): Promise<string | undefined> {
  const file = await open(path, 'r');
  try {
    const { bytesRead, buffer } = await file.read(Buffer.alloc(limit), 0, limit, 0);
    return bytesRead < limit ? buffer.toString('utf8', 0, bytesRead) : undefined;
  } finally {
    await file.close();
  }
}
