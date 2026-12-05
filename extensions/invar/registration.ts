// Adapted from zhugez/invar's Pi adapter (Apache-2.0; see LICENSE).

import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { getAgentDir } from '@earendil-works/pi-coding-agent';

export const CONFIG_LIMIT = 256 * 1024;
export const SNAPSHOT_LIMIT = 20 * 1024 * 1024;
export const REVIEW_LIMIT = 50 * 1024;
export const PIN_KEYS = ['config', 'baseline', 'executable'] as const;
export const READ_ONLY_CORE_TOOLS = new Set(['read', 'grep', 'find', 'ls']);
type Pins = Record<(typeof PIN_KEYS)[number], string>;
export type Registration = { version: 1; root: string; binary: string; pins: Pins };
export type Verdict = { ok: boolean; content: string };
export type Snapshot = {
  config: unknown;
  observations: { id: string; exit_code: number; stdout: { hex: string }; stderr: { hex: string } }[];
};

export function digest(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function absent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

export async function regular(file: string, limit: number): Promise<Buffer> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error(`Invalid or oversized file: ${file}`);
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, null);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length !== stat.size) throw new Error(`File changed while reading: ${file}`);
    return bytes.subarray(0, length);
  } finally {
    await handle.close();
  }
}

export function registrationPath(root: string): string {
  return join(getAgentDir(), 'invar', `${digest(root)}.json`);
}

export function binaryPath(): string {
  const selected = process.env.INVAR_BIN ?? join(homedir(), '.local', 'bin', 'invar');
  if (!isAbsolute(selected)) throw new Error('INVAR_BIN must be an absolute path.');
  return selected;
}

export async function atomic(file: string, text: string, mode = 0o600): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text, { flag: 'wx', mode });
    await rename(temporary, file);
  } finally {
    await unlink(temporary).catch((error) => {
      if (!absent(error)) throw error;
    });
  }
}

export async function registration(root: string): Promise<Registration | undefined> {
  let raw: Buffer;
  try {
    raw = await regular(registrationPath(root), 64 * 1024);
  } catch (error) {
    if (absent(error)) return undefined;
    throw error;
  }
  const saved = JSON.parse(raw.toString('utf8')) as Registration;
  if (
    saved.version !== 1 ||
    saved.root !== root ||
    typeof saved.binary !== 'string' ||
    !isAbsolute(saved.binary) ||
    PIN_KEYS.some((key) => typeof saved.pins?.[key] !== 'string' || !/^[a-f0-9]{64}$/.test(saved.pins[key]))
  ) {
    throw new Error('Invalid Invar registration. Run /invar setup to review it again.');
  }
  return saved;
}

export async function fingerprints(root: string, binary: string): Promise<Pins> {
  return {
    config: digest(await regular(join(root, 'invar.json'), CONFIG_LIMIT)),
    baseline: digest(await regular(join(root, '.invar', 'accepted.json'), SNAPSHOT_LIMIT)),
    executable: digest(await regular(binary, 64 * 1024 * 1024)),
  };
}

export function escaped(hex: string): string {
  return JSON.stringify(Buffer.from(hex, 'hex').toString('latin1')).replace(
    /[\u007f-\u00ff]/g,
    (char) => `\\u00${char.charCodeAt(0).toString(16).padStart(2, '0')}`,
  );
}
