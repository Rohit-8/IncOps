import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { workspaceRoot } from '../core/env.js';
import { db } from '../core/state.js';

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'incident';
}

function todayUTC(): string {
  const d = new Date();
  return (
    d.getUTCFullYear().toString() +
    '-' +
    String(d.getUTCMonth() + 1).padStart(2, '0') +
    '-' +
    String(d.getUTCDate()).padStart(2, '0')
  );
}

const evidenceSchema = z
  .array(
    z.object({
      kind: z.string(),
      ref: z.string(),
      note: z.string().optional(),
    }),
  )
  .optional();

export function registerReportTool(server: McpServer): void {
  server.registerTool(
    'rootcause.write_report',
    {
      description:
        'Write a root-cause markdown report for an incident to docs/incidents/<date>-<id>-<slug>.md in the workspace. Returns the path.',
      inputSchema: {
        incident_id: z.string(),
        title: z.string().min(1),
        root_cause: z.string().min(1),
        fix_summary: z.string().min(1),
        affected_files: z.array(z.string()).optional(),
        evidence: evidenceSchema,
        verification: z.string().optional(),
        follow_ups: z.array(z.string()).optional(),
      },
    },
    async ({ incident_id, title, root_cause, fix_summary, affected_files, evidence, verification, follow_ups }) => {
      const row = db
        .prepare(
          `SELECT env, normalized, splunk_strategy, created_at FROM incidents WHERE id = ?`,
        )
        .get(incident_id) as
        | { env: string; normalized: string; splunk_strategy: string; created_at: string }
        | undefined;

      if (!row) {
        return {
          isError: true,
          content: [{ type: 'text', text: `incident not found: ${incident_id}` }],
        };
      }

      const normalized = JSON.parse(row.normalized) as {
        service_guess: string;
        time_window: { from: string; to: string };
      };

      const envLine =
        row.env === 'local' && row.splunk_strategy === 'deployed_equivalent'
          ? `local *(deployed-equivalent env consulted in Splunk)*`
          : row.env;

      const evidenceLines =
        evidence?.length
          ? evidence.map(e => `- **${e.kind}** \`${e.ref}\`${e.note ? ` — ${e.note}` : ''}`).join('\n')
          : '- _(none recorded)_';

      const affectedLines =
        affected_files?.length ? affected_files.map(f => `- \`${f}\``).join('\n') : '- _(none recorded)_';

      const followUpsLines =
        follow_ups?.length ? follow_ups.map(f => `- [ ] ${f}`).join('\n') : '- [ ] _(none recorded)_';

      const body = `# Incident ${incident_id} — ${title}

- **Environment:** ${envLine}
- **Service:** ${normalized.service_guess}
- **Time window:** ${normalized.time_window.from} → ${normalized.time_window.to}
- **Opened at:** ${row.created_at}

## Root cause
${root_cause}

## Fix summary
${fix_summary}

## Affected files
${affectedLines}

## Evidence
${evidenceLines}

## Verification
${verification ?? '_(pending developer verification)_'}

## Follow-ups
${followUpsLines}
`;

      const fileName = `${todayUTC()}-${incident_id}-${slugify(title)}.md`;
      const dir = join(workspaceRoot(), 'docs', 'incidents');
      mkdirSync(dir, { recursive: true });
      const fullPath = join(dir, fileName);
      writeFileSync(fullPath, body, 'utf8');

      return {
        content: [
          { type: 'text', text: JSON.stringify({ path: fullPath }, null, 2) },
        ],
      };
    },
  );
}
