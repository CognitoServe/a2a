// Builds the program and its installer without this computer's folder names in it: Rust writes the full path of every
// library's source into its error texts, and those begin with the Windows user name of whoever builds (D-084).
// /Brepro: the linker writes a hash of the program instead of the time, so the same source gives the same program.
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..');
export function withoutLocalPaths(env) {
  const separator = '\x1f'; // CARGO_ENCODED_RUSTFLAGS: paths may hold spaces
  const cargo = env.CARGO_HOME ?? join(homedir(), '.cargo');
  const rustup = env.RUSTUP_HOME ?? join(homedir(), '.rustup');
  const flags = [`--remap-path-prefix=${homedir()}=home`, `--remap-path-prefix=${rustup}=rustup`, `--remap-path-prefix=${cargo}=cargo`, `--remap-path-prefix=${join(desktop, '..')}=a2a`, '-Clink-arg=/Brepro'];
  return { ...env, CARGO_ENCODED_RUSTFLAGS: flags.join(separator) };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(spawnSync('npx', ['tauri', 'build'], { cwd: desktop, env: withoutLocalPaths(process.env), stdio: 'inherit', shell: true }).status ?? 1);
}
