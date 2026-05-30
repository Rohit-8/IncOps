import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ALL_ENVS, pickStrategy, type Env, deployedEquivalentEnv } from '../core/env.js';
import { db } from '../core/state.js';

type NormalizedHttp = { method: string; url: string; status?: number };
type Normalized = {
  service_guess: string;
  error_signature: string;
  trace_id?: string;
  http?: NormalizedHttp;
  time_window: { from: string; to: string };
};

const TRACE_RE = /\b(?:trace[-_ ]?id|x-trace-id|traceparent)\s*[:=]\s*["']?([0-9a-f-]{8,})/i;
const HTTP_METHOD_RE = /\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b\s+(https?:\/\/\S+|\/\S+)/i;
const STATUS_RE = /\b(?:HTTP\/\d\.\d\s+|status[=:\s]+)(\d{3})\b/i;
const ERROR_LINE_RE = /^(?:.*?(?:Error|Exception|Panic|FATAL|Traceback)[^\n]*)$/im;
const SERVICE_HINT_RE = /\bservice\s*[:=]\s*["']?([a-zA-Z0-9._-]+)/i;

function newIncidentId(): string {
  const d = new Date();
  const yyyymmdd =
    d.getUTCFullYear().toString() +
    String(d.getUTCMonth() + 1).padStart(2, '0') +
    String(d.getUTCDate()).padStart(2, '0');
  return `inc_${yyyymmdd}_${randomBytes(3).toString('hex')}`;
}

function normalize(rawInput: string, hints?: { service?: string; trace_id?: string }): Normalized {
  const http: NormalizedHttp | undefined = (() => {
    const m = rawInput.match(HTTP_METHOD_RE);
    if (!m) return undefined;
    const s = rawInput.match(STATUS_RE);
    const out: NormalizedHttp = { method: m[1]!.toUpperCase(), url: m[2]! };
    if (s) out.status = Number(s[1]);
    return out;
  })();

  const trace_id = hints?.trace_id ?? rawInput.match(TRACE_RE)?.[1];

  const errLine = rawInput.match(ERROR_LINE_RE)?.[0]?.trim();
  const firstNonEmpty = rawInput.split(/\r?\n/).map(l => l.trim()).find(Boolean) ?? '';
  const error_signature = (errLine || firstNonEmpty).slice(0, 500);

  const service_guess = hints?.service || rawInput.match(SERVICE_HINT_RE)?.[1] || 'unknown';

  const to = new Date();
  const from = new Date(to.getTime() - 15 * 60 * 1000);
  const time_window = { from: from.toISOString(), to: to.toISOString() };

  const out: Normalized = { service_guess, error_signature, time_window };
  if (trace_id) out.trace_id = trace_id;
  if (http) out.http = http;
  return out;
}

const envSchema = z.enum(ALL_ENVS as unknown as [Env, ...Env[]]);

export function registerIncidentTools(server: McpServer): void {
  server.registerTool(
    'incident.start',
    {
      description:
        'Normalize a raw incident input (log line, stack trace, curl, free text) into a structured incident record. Returns an incident_id, a normalized payload, and a splunk_strategy that tells the agent how to handle env="local".',
      inputSchema: {
        raw_input: z.string().min(1).describe('Raw text pasted by the developer.'),
        env: envSchema.describe('Environment the incident was observed in.'),
        hints: z
          .object({
            service: z.string().optional(),
            trace_id: z.string().optional(),
            deployed_equivalent_env: envSchema.optional(),
          })
          .optional(),
      },
    },
    async ({ raw_input, env, hints }) => {
      const incident_id = newIncidentId();
      const normalized = normalize(raw_input, hints);
      const splunk_strategy = pickStrategy(env, raw_input);

      db.prepare(
        `INSERT INTO incidents (id, created_at, env, raw_input, normalized, splunk_strategy)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        incident_id,
        new Date().toISOString(),
        env,
        raw_input,
        JSON.stringify(normalized),
        splunk_strategy,
      );

      const payload = {
        incident_id,
        env,
        normalized,
        splunk_strategy,
        suggested_equivalent_env:
          splunk_strategy === 'deployed_equivalent'
            ? hints?.deployed_equivalent_env ?? deployedEquivalentEnv()
            : undefined,
      };

      return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
    },
  );

  server.registerTool(
    'incident.get',
    {
      description: 'Retrieve a previously normalized incident plus any notes the agent has recorded.',
      inputSchema: { incident_id: z.string() },
    },
    async ({ incident_id }) => {
      const row = db
        .prepare(`SELECT id, created_at, env, raw_input, normalized, splunk_strategy FROM incidents WHERE id = ?`)
        .get(incident_id) as
        | { id: string; created_at: string; env: string; raw_input: string; normalized: string; splunk_strategy: string }
        | undefined;

      if (!row) {
        return {
          isError: true,
          content: [{ type: 'text', text: `incident not found: ${incident_id}` }],
        };
      }

      const notes = db
        .prepare(`SELECT created_at, note FROM incident_notes WHERE incident_id = ? ORDER BY id ASC`)
        .all(incident_id);

      const payload = {
        incident_id: row.id,
        created_at: row.created_at,
        env: row.env,
        raw_input: row.raw_input,
        normalized: JSON.parse(row.normalized),
        splunk_strategy: row.splunk_strategy,
        notes,
      };

      return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
    },
  );

  server.registerTool(
    'incident.note',
    {
      description: 'Append a note to an incident (agent scratchpad, persisted across sessions).',
      inputSchema: {
        incident_id: z.string(),
        note: z.string().min(1),
      },
    },
    async ({ incident_id, note }) => {
      const exists = db.prepare(`SELECT 1 FROM incidents WHERE id = ?`).get(incident_id);
      if (!exists) {
        return {
          isError: true,
          content: [{ type: 'text', text: `incident not found: ${incident_id}` }],
        };
      }
      db.prepare(
        `INSERT INTO incident_notes (incident_id, created_at, note) VALUES (?, ?, ?)`,
      ).run(incident_id, new Date().toISOString(), note);
      return { content: [{ type: 'text', text: 'ok' }] };
    },
  );
}
