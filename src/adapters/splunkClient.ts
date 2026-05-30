import { readToken } from '../core/secrets.js';
import { log, type ExtraLike } from '../core/progress.js';

function baseUrl(): string {
  const b = process.env.SPLUNK_URL;
  if (!b) throw new Error('SPLUNK_URL not set');
  return b.replace(/\/+$/, '');
}

function token(): string {
  const t = readToken('SPLUNK_TOKEN_FILE', 'SPLUNK_TOKEN');
  if (!t) throw new Error('Splunk token not configured. Set SPLUNK_TOKEN or SPLUNK_TOKEN_FILE.');
  return t;
}

async function postForm(path: string, body: URLSearchParams): Promise<unknown> {
  const r = await fetch(`${baseUrl()}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token()}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body,
  });
  if (!r.ok) {
    const text = await r.text().catch(() => '');
    throw new Error(`splunk ${r.status} ${r.statusText} on ${path}: ${text.slice(0, 500)}`);
  }
  return r.json();
}

async function getJson(path: string): Promise<any> {
  const sep = path.includes('?') ? '&' : '?';
  const url = `${baseUrl()}${path}${sep}output_mode=json`;
  const r = await fetch(url, {
    headers: { Authorization: `Bearer ${token()}`, Accept: 'application/json' },
  });
  if (!r.ok) {
    const text = await r.text().catch(() => '');
    throw new Error(`splunk ${r.status} ${r.statusText} on ${path}: ${text.slice(0, 500)}`);
  }
  return r.json();
}

export interface SplunkSearchOpts {
  query: string;
  earliestTime?: string;
  latestTime?: string;
  maxResults?: number;
  pollIntervalMs?: number;
  timeoutMs?: number;
}

export interface SplunkSearchResult {
  sid: string;
  eventCount: number;
  events: unknown[];
}

/**
 * Submit a Splunk search job, poll until done while emitting `notifications/message`
 * updates so the IDE-side developer sees the search is alive, then return the full
 * result set (no artificial cap unless caller passed `maxResults`).
 */
export async function splunkSearch(opts: SplunkSearchOpts, extra?: ExtraLike): Promise<SplunkSearchResult> {
  const trimmed = opts.query.trimStart();
  const search =
    trimmed.startsWith('search ') || trimmed.startsWith('|') ? opts.query : `search ${opts.query}`;

  const body = new URLSearchParams({ search, output_mode: 'json' });
  if (opts.earliestTime) body.set('earliest_time', opts.earliestTime);
  if (opts.latestTime) body.set('latest_time', opts.latestTime);

  await log(extra, 'Submitting Splunk search…');
  const created = (await postForm('/services/search/jobs', body)) as { sid: string };
  const sid = created.sid;
  await log(extra, `Splunk job submitted: sid=${sid}`);

  const interval = opts.pollIntervalMs ?? 2000;
  const timeout = opts.timeoutMs ?? 120_000;
  const start = Date.now();

  for (;;) {
    const status = await getJson(`/services/search/jobs/${encodeURIComponent(sid)}`);
    const entry = status?.entry?.[0]?.content ?? {};
    const isDone = entry.isDone === true || entry.dispatchState === 'DONE';
    const eventCount = Number(entry.eventCount ?? 0);
    const progressPct = Math.round(Number(entry.doneProgress ?? 0) * 100);

    if (isDone) {
      await log(extra, `Splunk job done (${eventCount} events)`);
      break;
    }

    const elapsedSec = Math.round((Date.now() - start) / 1000);
    await log(extra, `Splunk job running ${elapsedSec}s — ${progressPct}%, ${eventCount} events so far…`);

    if (Date.now() - start > timeout) {
      throw new Error(`splunk job ${sid} did not complete within ${Math.round(timeout / 1000)}s`);
    }
    await new Promise(res => setTimeout(res, interval));
  }

  const count = opts.maxResults && opts.maxResults > 0 ? opts.maxResults : 0;
  const results = await getJson(`/services/search/jobs/${encodeURIComponent(sid)}/results?count=${count}`);
  const events: unknown[] = results?.results ?? [];
  await log(extra, `Splunk returned ${events.length} events`);

  return { sid, eventCount: events.length, events };
}
