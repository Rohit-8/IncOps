import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';

/**
 * Resolve a secret from an inline env var, falling back to a file path env var.
 * File path may begin with `~` for the user's home directory.
 */
export function readToken(envVarFile: string, envVarInline: string): string | undefined {
  const inline = process.env[envVarInline];
  if (inline && inline.trim()) return inline.trim();

  const path = process.env[envVarFile];
  if (!path) return undefined;

  const resolved = path.startsWith('~') ? path.replace(/^~/, homedir()) : path;
  try {
    return readFileSync(resolved, 'utf8').trim();
  } catch {
    return undefined;
  }
}
