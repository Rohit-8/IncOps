import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ALL_ENVS, type Env } from '../core/env.js';
import { splunkSearch } from '../adapters/splunkClient.js';
import type { ExtraLike } from '../core/progress.js';

const envSchema = z.enum(ALL_ENVS as unknown as [Env, ...Env[]]);

function rejectLocal(env: Env) {
  if (env === 'local') {
    return {
      isError: true as const,
      content: [
        {
          type: 'text' as const,
          text:
            'Splunk does not store localhost logs. Call incident.start with env="local" to get a splunk_strategy, then either retry with the deployed-equivalent env (e.g. "dev") or switch to a code-only investigation.',
        },
      ],
    };
  }
  return null;
}

export function registerSplunkTools(server: McpServer): void {
  server.registerTool(
    'splunk.search',
    {
      description:
        'Run a Splunk search and return the full result set (no artificial cap unless max_results is set). Streams progress as MCP log notifications during the Splunk job.',
      inputSchema: {
        query: z.string().min(1),
        env: envSchema,
        from: z.string().optional().describe('Splunk earliest_time, e.g. "-15m" or ISO timestamp.'),
        to: z.string().optional().describe('Splunk latest_time.'),
        max_results: z.number().int().positive().optional(),
      },
    },
    async ({ query, env, from, to, max_results }, extra) => {
      const blocked = rejectLocal(env);
      if (blocked) return blocked;

      const opts: Parameters<typeof splunkSearch>[0] = { query };
      if (from) opts.earliestTime = from;
      if (to) opts.latestTime = to;
      if (max_results !== undefined) opts.maxResults = max_results;

      const result = await splunkSearch(opts, extra as ExtraLike);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.registerTool(
    'splunk.get_trace',
    {
      description: 'Fetch all Splunk events tagged with a given trace_id, ordered by time.',
      inputSchema: {
        trace_id: z.string().min(1),
        env: envSchema,
      },
    },
    async ({ trace_id, env }, extra) => {
      const blocked = rejectLocal(env);
      if (blocked) return blocked;
      const q = `search trace_id="${trace_id}" OR traceparent="${trace_id}" | sort 0 _time`;
      const result = await splunkSearch({ query: q, earliestTime: '-24h' }, extra as ExtraLike);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.registerTool(
    'splunk.tail',
    {
      description: 'Recent Splunk events matching a query (short lookback window, default 5 minutes).',
      inputSchema: {
        query: z.string().min(1),
        env: envSchema,
        seconds: z.number().int().positive().max(3600).optional(),
      },
    },
    async ({ query, env, seconds }, extra) => {
      const blocked = rejectLocal(env);
      if (blocked) return blocked;
      const result = await splunkSearch(
        { query, earliestTime: `-${seconds ?? 300}s` },
        extra as ExtraLike,
      );
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    },
  );
}
