import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { bitbucket } from '../adapters/bitbucketClient.js';
import { log, type ExtraLike } from '../core/progress.js';

export function registerBitbucketTools(server: McpServer): void {
  server.registerTool(
    'bitbucket.search_code',
    {
      description: 'Search code across a Bitbucket workspace. Returns full results (no cap).',
      inputSchema: {
        query: z.string().min(1),
        workspace: z.string().optional(),
      },
    },
    async ({ query, workspace }, extra) => {
      await log(extra as ExtraLike, `Searching Bitbucket for "${query}"…`);
      const r = await bitbucket.searchCode(query, workspace);
      return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] };
    },
  );

  server.registerTool(
    'bitbucket.get_file',
    {
      description: 'Fetch full file contents at a ref (default HEAD).',
      inputSchema: {
        repo: z.string(),
        path: z.string(),
        ref: z.string().optional(),
        workspace: z.string().optional(),
      },
    },
    async ({ repo, path, ref, workspace }, extra) => {
      const r = ref ?? 'HEAD';
      await log(extra as ExtraLike, `Fetching ${repo}:${path}@${r}…`);
      const content = await bitbucket.getFile(repo, path, r, workspace);
      return { content: [{ type: 'text', text: content }] };
    },
  );

  server.registerTool(
    'bitbucket.recent_commits',
    {
      description: 'List recent commits in a repo, optionally filtered by path or branch.',
      inputSchema: {
        repo: z.string(),
        path: z.string().optional(),
        branch: z.string().optional(),
        limit: z.number().int().positive().max(100).optional(),
        workspace: z.string().optional(),
      },
    },
    async ({ repo, path, branch, limit, workspace }, extra) => {
      await log(extra as ExtraLike, `Fetching commits for ${repo}…`);
      const opts: { path?: string; branch?: string; limit?: number } = {};
      if (path) opts.path = path;
      if (branch) opts.branch = branch;
      if (limit !== undefined) opts.limit = limit;
      const r = await bitbucket.recentCommits(repo, opts, workspace);
      return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] };
    },
  );

  server.registerTool(
    'bitbucket.get_commit',
    {
      description: 'Fetch commit metadata and full diff.',
      inputSchema: {
        repo: z.string(),
        hash: z.string(),
        workspace: z.string().optional(),
      },
    },
    async ({ repo, hash, workspace }, extra) => {
      await log(extra as ExtraLike, `Fetching commit ${hash.slice(0, 8)}…`);
      const r = await bitbucket.getCommit(repo, hash, workspace);
      return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] };
    },
  );

  server.registerTool(
    'bitbucket.get_pr',
    {
      description: 'Fetch PR metadata and full diff.',
      inputSchema: {
        repo: z.string(),
        pr_id: z.number().int().positive(),
        workspace: z.string().optional(),
      },
    },
    async ({ repo, pr_id, workspace }, extra) => {
      await log(extra as ExtraLike, `Fetching PR #${pr_id}…`);
      const r = await bitbucket.getPr(repo, pr_id, workspace);
      return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] };
    },
  );

  server.registerTool(
    'bitbucket.list_prs_touching',
    {
      description: 'List recent PRs whose diff touches a given path (scans recent PR diffs).',
      inputSchema: {
        repo: z.string(),
        path: z.string(),
        since: z.string().optional().describe('ISO timestamp; PRs updated before this are skipped.'),
        state: z.enum(['MERGED', 'OPEN', 'DECLINED', 'SUPERSEDED']).optional(),
        limit: z.number().int().positive().max(50).optional(),
        workspace: z.string().optional(),
      },
    },
    async ({ repo, path, since, state, limit, workspace }, extra) => {
      await log(extra as ExtraLike, `Scanning recent PRs in ${repo} for path "${path}"…`);
      const opts: { since?: string; state?: string; limit?: number } = {};
      if (since) opts.since = since;
      if (state) opts.state = state;
      if (limit !== undefined) opts.limit = limit;
      const r = await bitbucket.listPrsTouching(repo, path, opts, workspace);
      return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] };
    },
  );
}
