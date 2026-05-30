export type Env = 'local' | 'dev' | 'tst' | 'uat' | 'prod';
export type SplunkStrategy = 'direct' | 'deployed_equivalent' | 'code_only';

export const ALL_ENVS: readonly Env[] = ['local', 'dev', 'tst', 'uat', 'prod'] as const;

const LOCALHOST_RE =
  /\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/i;

export function isLocalLike(text: string): boolean {
  return LOCALHOST_RE.test(text);
}

export function workspaceRoot(): string {
  return process.env.INCOPS_WORKSPACE || process.cwd();
}

export function deployedEquivalentEnv(): Env {
  const v = (process.env.INCOPS_LOCAL_EQUIVALENT_ENV || 'dev').toLowerCase();
  return (ALL_ENVS as readonly string[]).includes(v) && v !== 'local' ? (v as Env) : 'dev';
}

/**
 * Picks the Splunk routing strategy for an incident. See SPEC §3.6.
 * Returns 'direct' for any non-local env; otherwise heuristically chooses
 * between 'code_only' (clearly local-only signals) and 'deployed_equivalent'.
 */
export function pickStrategy(env: Env, rawInput: string): SplunkStrategy {
  if (env !== 'local') return 'direct';
  if (isLocalLike(rawInput)) return 'code_only';
  const ws = workspaceRoot();
  if (ws && rawInput.includes(ws)) return 'code_only';
  return 'deployed_equivalent';
}
