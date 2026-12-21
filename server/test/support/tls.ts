/**
 * Throwaway TLS material for tests (D-037 step 7a): a self-signed certificate for 127.0.0.1 and localhost,
 * generated at run time with OpenSSL so that no private key is ever committed. Written to `directory`.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const CANDIDATES = ['openssl', 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe', 'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe'];

function openssl(): string {
  for (const candidate of CANDIDATES) {
    if (candidate.includes('\\') && !existsSync(candidate)) continue;
    if (spawnSync(candidate, ['version'], { windowsHide: true }).status === 0) return candidate;
  }
  throw new Error('OpenSSL is needed to generate test certificates (Git for Windows ships one)');
}

export interface TestCertificate {
  readonly certPath: string;
  readonly keyPath: string;
  readonly cert: string;
  readonly key: string;
}

export function makeCertificate(directory: string, name = 'server'): TestCertificate {
  const certPath = join(directory, `${name}.crt`);
  const keyPath = join(directory, `${name}.key`);
  const result = spawnSync(
    openssl(),
    ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=a2a-test', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost', '-keyout', keyPath, '-out', certPath],
    { windowsHide: true, encoding: 'utf8' },
  );
  if (result.status !== 0) throw new Error('certificate generation failed');
  return { certPath, keyPath, cert: readFileSync(certPath, 'utf8'), key: readFileSync(keyPath, 'utf8') };
}
