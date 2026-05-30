import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ALL_ENVS, type Env } from '../core/env.js';
import { db } from '../core/state.js';
import { log, type ExtraLike } from '../core/progress.js';

const envSchema = z.enum(ALL_ENVS as unknown as [Env, ...Env[]]);

const STRIPPED_HEADERS = new Set(['authorization', 'cookie', 'set-cookie', 'x-api-key', 'proxy-authorization']);

interface ParsedCurl {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

/**
 * Minimal shell-like tokenizer + curl parser. Handles `-X`, `-H`, `-d` /
 * `--data*`, and a positional URL. Unknown flags are silently skipped.
 */
function parseCurl(curl: string): ParsedCurl | null {
  let method = 'GET';
  const headers: Record<string, string> = {};
  let body: string | undefined;
  let url = '';

  const tokens = curl.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
  const unquote = (s: string) => s.replace(/^['"]|['"]$/g, '');

  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i];
    if (!raw) continue;
    const t = unquote(raw);
    if (t === 'curl') continue;

    if (t === '-X' || t === '--request') {
      const next = tokens[++i];
      if (next) method = unquote(next).toUpperCase();
      continue;
    }
    if (t === '-H' || t === '--header') {
      const next = tokens[++i];
      if (!next) continue;
      const h = unquote(next);
      const idx = h.indexOf(':');
      if (idx > 0) headers[h.slice(0, idx).trim()] = h.slice(idx + 1).trim();
      continue;
    }
    if (t === '-d' || t === '--data' || t === '--data-raw' || t === '--data-binary') {
      const next = tokens[++i];
      if (next) body = unquote(next);
      if (method === 'GET') method = 'POST';
      continue;
    }
    if (t.startsWith('http://') || t.startsWith('https://')) {
      url = t;
      continue;
    }
    if (t.startsWith('-')) {
      // skip unknown flag; if it takes a value the next token will be consumed harmlessly
      continue;
    }
  }

  if (!url) return null;
  return { method, url, headers, body };
}

interface ResolvedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export function registerCurlTool(server: McpServer): void {
  server.registerTool(
    'curl.replay',
    {
      description:
        'Re-execute an HTTP request (from a curl string or a previously stored incident). Env-gated: local/dev allowed; tst/uat require confirm; prod denied unless INCOPS_ALLOW_PROD_REPLAY=true and GET/HEAD only.',
      inputSchema: {
        incident_id: z.string().optional(),
        curl: z.string().optional(),
        env: envSchema,
        confirm: z.boolean().optional(),
      },
    },
    async ({ incident_id, curl, env, confirm }, extra) => {
      let req: ResolvedRequest | null = null;

      if (curl) {
        req = parseCurl(curl);
        if (!req) {
          return {
            isError: true,
            content: [{ type: 'text', text: 'could not parse curl: no URL found' }],
          };
        }
      } else if (incident_id) {
        const row = db
          .prepare('SELECT raw_input, normalized FROM incidents WHERE id = ?')
          .get(incident_id) as { raw_input: string; normalized: string } | undefined;
        if (!row) {
          return {
            isError: true,
            content: [{ type: 'text', text: `incident not found: ${incident_id}` }],
          };
        }
        const parsed = parseCurl(row.raw_input);
        if (parsed) {
          req = parsed;
        } else {
          const n = JSON.parse(row.normalized) as { http?: { method: string; url: string } };
          if (n.http?.url) req = { method: n.http.method, url: n.http.url, headers: {} };
        }
        if (!req) {
          return {
            isError: true,
            content: [{ type: 'text', text: 'incident has no replayable HTTP request' }],
          };
        }
      } else {
        return {
          isError: true,
          content: [{ type: 'text', text: 'provide either `curl` or `incident_id`' }],
        };
      }

      // Env gating (SPEC §3.4 + §3.6)
      if (env === 'prod') {
        if (process.env.INCOPS_ALLOW_PROD_REPLAY !== 'true') {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: 'prod replay denied. Set INCOPS_ALLOW_PROD_REPLAY=true on the MCP server to enable (GET/HEAD only).',
              },
            ],
          };
        }
        if (!['GET', 'HEAD'].includes(req.method)) {
          return {
            isError: true,
            content: [{ type: 'text', text: `prod replay restricted to GET/HEAD, got ${req.method}` }],
          };
        }
      } else if ((env === 'tst' || env === 'uat') && !confirm) {
        return {
          isError: true,
          content: [{ type: 'text', text: `${env} replay requires confirm: true` }],
        };
      }
      // local and dev: allowed without confirm

      const sentHeaders: Record<string, string> = {};
      const stripped: string[] = [];
      for (const [k, v] of Object.entries(req.headers)) {
        if (STRIPPED_HEADERS.has(k.toLowerCase())) {
          stripped.push(k);
          continue;
        }
        sentHeaders[k] = v;
      }

      await log(extra as ExtraLike, `Replaying ${req.method} ${req.url} against ${env}…`);

      const init: RequestInit = { method: req.method, headers: sentHeaders };
      if (req.body !== undefined) init.body = req.body;
      const r = await fetch(req.url, init);
      const text = await r.text();
      const respHeaders: Record<string, string> = {};
      r.headers.forEach((v, k) => {
        respHeaders[k] = v;
      });

      const payload = {
        request: { method: req.method, url: req.url, headers: sentHeaders, body: req.body, stripped_headers: stripped },
        response: { status: r.status, statusText: r.statusText, headers: respHeaders, body: text },
        env,
      };
      return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
    },
  );
}
