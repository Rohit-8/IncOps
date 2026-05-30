import { readToken } from '../core/secrets.js';

const BASE = process.env.BITBUCKET_BASE_URL;
const DEFAULT_WORKSPACE = process.env.BITBUCKET_WORKSPACE;

function authHeader(): string {
  const t = readToken('BITBUCKET_TOKEN_FILE', 'BITBUCKET_TOKEN');
  if (!t) throw new Error('Bitbucket token not configured. Set BITBUCKET_TOKEN or BITBUCKET_TOKEN_FILE.');
  // "user:app_password" → Basic auth; otherwise Bearer (workspace/repo access token)
  if (t.includes(':')) return 'Basic ' + Buffer.from(t).toString('base64');
  return 'Bearer ' + t;
}

function resolveWorkspace(ws?: string): string {
  const out = ws || DEFAULT_WORKSPACE;
  if (!out) throw new Error('No workspace provided and BITBUCKET_WORKSPACE not set.');
  return out;
}

async function bbJson<T>(path: string): Promise<T> {
  const url = path.startsWith('http') ? path : `${BASE}${path}`;
  const r = await fetch(url, {
    headers: { Accept: 'application/json', Authorization: authHeader() },
  });
  if (!r.ok) {
    const body = await r.text().catch(() => '');
    throw new Error(`bitbucket ${r.status} ${r.statusText} on ${path}: ${body.slice(0, 500)}`);
  }
  return (await r.json()) as T;
}

async function bbText(path: string): Promise<string> {
  const url = path.startsWith('http') ? path : `${BASE}${path}`;
  const r = await fetch(url, { headers: { Authorization: authHeader() } });
  if (!r.ok) {
    const body = await r.text().catch(() => '');
    throw new Error(`bitbucket ${r.status} ${r.statusText} on ${path}: ${body.slice(0, 500)}`);
  }
  return r.text();
}

function pathSegment(p: string): string {
  return p.split('/').map(encodeURIComponent).join('/');
}

export const bitbucket = {
  async searchCode(query: string, workspace?: string): Promise<unknown> {
    const ws = resolveWorkspace(workspace);
    return bbJson(`/workspaces/${encodeURIComponent(ws)}/search/code?search_query=${encodeURIComponent(query)}`);
  },

  async getFile(repo: string, path: string, ref: string, workspace?: string): Promise<string> {
    const ws = resolveWorkspace(workspace);
    return bbText(
      `/repositories/${encodeURIComponent(ws)}/${encodeURIComponent(repo)}/src/${encodeURIComponent(ref)}/${pathSegment(path)}`,
    );
  },

  async recentCommits(
    repo: string,
    opts: { path?: string; branch?: string; limit?: number },
    workspace?: string,
  ): Promise<unknown> {
    const ws = resolveWorkspace(workspace);
    const params = new URLSearchParams();
    if (opts.path) params.set('path', opts.path);
    if (opts.branch) params.set('include', opts.branch);
    params.set('pagelen', String(Math.min(opts.limit ?? 25, 100)));
    return bbJson(`/repositories/${encodeURIComponent(ws)}/${encodeURIComponent(repo)}/commits?${params.toString()}`);
  },

  async getCommit(repo: string, hash: string, workspace?: string): Promise<{ meta: unknown; diff: string }> {
    const ws = resolveWorkspace(workspace);
    const meta = await bbJson(
      `/repositories/${encodeURIComponent(ws)}/${encodeURIComponent(repo)}/commit/${encodeURIComponent(hash)}`,
    );
    const diff = await bbText(
      `/repositories/${encodeURIComponent(ws)}/${encodeURIComponent(repo)}/diff/${encodeURIComponent(hash)}`,
    );
    return { meta, diff };
  },

  async getPr(repo: string, prId: number, workspace?: string): Promise<{ meta: unknown; diff: string }> {
    const ws = resolveWorkspace(workspace);
    const meta = await bbJson(
      `/repositories/${encodeURIComponent(ws)}/${encodeURIComponent(repo)}/pullrequests/${prId}`,
    );
    const diff = await bbText(
      `/repositories/${encodeURIComponent(ws)}/${encodeURIComponent(repo)}/pullrequests/${prId}/diff`,
    );
    return { meta, diff };
  },

  async listPrsTouching(
    repo: string,
    path: string,
    opts: { since?: string; state?: string; limit?: number },
    workspace?: string,
  ): Promise<{ values: Array<{ id: number; title: string; author?: string; updated_on: string; link?: string }> }> {
    const ws = resolveWorkspace(workspace);
    const params = new URLSearchParams();
    params.set('state', opts.state || 'MERGED');
    params.set('pagelen', String(Math.min(opts.limit ?? 25, 50)));
    const prs = await bbJson<{
      values?: Array<{
        id: number;
        title: string;
        updated_on: string;
        author?: { display_name?: string };
        links?: { html?: { href?: string } };
      }>;
    }>(`/repositories/${encodeURIComponent(ws)}/${encodeURIComponent(repo)}/pullrequests?${params.toString()}`);

    const matches: Array<{ id: number; title: string; author?: string; updated_on: string; link?: string }> = [];
    const needle = path.replace(/^\/+/, '');
    for (const pr of prs.values ?? []) {
      if (opts.since && pr.updated_on < opts.since) continue;
      try {
        const diff = await bbText(
          `/repositories/${encodeURIComponent(ws)}/${encodeURIComponent(repo)}/pullrequests/${pr.id}/diff`,
        );
        if (diff.includes(` a/${needle}`) || diff.includes(` b/${needle}`) || diff.includes(`/${needle}\n`)) {
          const entry: { id: number; title: string; author?: string; updated_on: string; link?: string } = {
            id: pr.id,
            title: pr.title,
            updated_on: pr.updated_on,
          };
          if (pr.author?.display_name) entry.author = pr.author.display_name;
          if (pr.links?.html?.href) entry.link = pr.links.html.href;
          matches.push(entry);
        }
      } catch {
        // skip PRs whose diff we can't fetch
      }
    }
    return { values: matches };
  },
};
