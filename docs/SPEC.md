# IncOps MCP — Spec

---

## 1. One-line definition

**IncOps MCP** is a Model Context Protocol server that lets an AI coding agent investigate, diagnose, and fix a production incident from inside the developer's IDE, using the developer's existing Splunk + Bitbucket + workspace as context.

The developer pastes any of: a stack trace, a log line, a failing curl, or a sentence describing what's broken — plus an environment (`local` / `dev` / `tst` / `uat` / `prod`) — and the agent does the rest by calling IncOps MCP tools in a loop.

At the end of the loop the agent:

1. **Applies the code fix** in the workspace (Copilot's native edit capability).
2. **Adds or updates test cases** that would have caught the bug.
3. **Runs the build** (and the relevant tests) via the IDE's terminal / task integration.
4. **Writes the root-cause `.md`** via the MCP `rootcause.write_report` tool.
5. **Hands off to the developer** to run the application, verify the fix, and decide whether to commit/push.

IncOps MCP **never commits, pushes, or deploys**. Those steps stay with the developer.

---

## 2. The reasoning loop (who does what)

```mermaid
sequenceDiagram
    participant Dev as Developer
    participant Copilot as Copilot Agent (LLM host)
    participant MCP as IncOps MCP server
    participant Splunk
    participant BB as Bitbucket
    participant FS as Workspace files

    Dev->>Copilot: "Checkout is 500'ing in UAT. Here's the curl + log."
    Copilot->>MCP: incident.start({input, env: "uat"})
    MCP-->>Copilot: incident_id + normalized context
    Copilot->>MCP: splunk.search({query, env, time_range})
    MCP->>Splunk: SPL via REST API
    MCP-->>Dev: progress: "Submitting Splunk search…"
    Splunk-->>MCP: results (may be 1000s of lines)
    MCP-->>Dev: progress: "Splunk returned 4,812 events"
    MCP-->>Copilot: full results (no artificial cap)
    Copilot->>MCP: bitbucket.search_code({query, repo})
    MCP-->>Dev: progress: "Searching Bitbucket…"
    MCP->>BB: code search
    BB-->>MCP: matches
    MCP-->>Copilot: file paths + snippets
    Copilot->>MCP: bitbucket.get_file({repo, path, ref})
    MCP-->>Copilot: file contents
    Note over Copilot: forms hypothesis
    Copilot->>FS: edit suspected file + add/update tests
    Copilot->>FS: run build + tests via IDE terminal
    Copilot->>MCP: rootcause.write_report(...)
    Copilot-->>Dev: "Fix applied, build green. Please run the app and verify."
    Copilot->>MCP: rootcause.write_report({incident_id, summary, fix})
    MCP->>FS: writes docs/incidents/<id>.md
    MCP-->>Copilot: path to report
    Copilot-->>Dev: "Here's the RCA, the fix is staged in foo.ts"
```

Key points:
- **Copilot owns the loop.** We do not build an orchestrator. The agent decides when to call which tool.
- **MCP owns the context.** Splunk, Bitbucket, normalization, report writing.
- **Workspace edits, test authoring, and running the build use Copilot's native capabilities.** Our MCP does not write code — it provides the evidence so Copilot can.
- **MCP narrates progress to the developer** via MCP `notifications/progress` and log messages, so longer-running steps (Splunk jobs, large code searches) feel transparent — *"Submitting Splunk search…", "Polling job (2s)…", "Returned 4,812 events", "Reading 3 candidate files…", "Drafting root-cause report…"*. Waiting is fine; silence is not.
- **Commit / push / deploy stay with the developer.** The MCP exposes no git-write, no push, no CI trigger, no deploy.

---

## 3. Tools the MCP server exposes (MVP set)

All tool responses are JSON. Tools do **not** artificially cap result size — Splunk and Bitbucket responses are returned in full. The MCP relies on the host agent's own context-window management, and uses **MCP progress notifications** (`notifications/progress`) and **log notifications** (`notifications/message`) during the call so the developer sees what is happening ("Splunk job submitted…", "Returned 4,812 events…", "Fetching file…"). Long-running tools (Splunk searches especially) submit a job and stream progress updates while polling, instead of blocking silently.

### 3.1 Incident lifecycle

| Tool | Inputs | Output | Notes |
|---|---|---|---|
| `incident.start` | `{ raw_input: string, env: "local"\|"dev"\|"tst"\|"uat"\|"prod", hints?: {service?, trace_id?, deployed_equivalent_env?} }` | `{ incident_id, normalized: {service_guess, error_signature, trace_id?, http?: {method,url,status}, time_window}, splunk_strategy: "direct" \| "deployed_equivalent" \| "code_only" }` | Heuristic parser. No LLM call inside the tool — pure string parsing + regex. When `env == "local"`, sets `splunk_strategy` per §3.6 so the agent knows whether to query Splunk for a deployed equivalent, or skip Splunk entirely. |
| `incident.get` | `{ incident_id }` | The same normalized context + accumulated findings | Lets the agent recover context mid-conversation |
| `incident.note` | `{ incident_id, note }` | `ok` | Agent's scratchpad, persisted to disk so a follow-up session can resume |

### 3.2 Splunk

| Tool | Inputs | Output |
|---|---|---|
| `splunk.search` | `{ query: string, env, from?, to?, max_results?: number }` | Full results (events + fields). No default cap. Sends `notifications/progress` while the Splunk job is queued/running. |
| `splunk.get_trace` | `{ trace_id, env }` | All events for that trace, ordered |
| `splunk.tail` | `{ query, env, seconds }` | Recent events (uses Splunk realtime or short lookback) |

No summary mode, no built-in truncation. Splunk frequently returns 1,000+ lines and the agent is expected to consume them. `max_results` is honored only if the agent explicitly passes it. The MCP is responsible for **streaming progress, not for filtering data**.

### 3.3 Bitbucket

| Tool | Inputs | Output |
|---|---|---|
| `bitbucket.search_code` | `{ query, repo?, project? }` | Full list of `{repo, path, line, snippet}` |
| `bitbucket.get_file` | `{ repo, path, ref? }` | Full file contents |
| `bitbucket.recent_commits` | `{ repo, path?, limit? }` | Commits with author, date, message, hash |
| `bitbucket.get_commit` | `{ repo, hash }` | Diff + message + author |
| `bitbucket.get_pr` | `{ repo, pr_id }` | Title, description, diff, reviewers |
| `bitbucket.list_prs_touching` | `{ repo, path, since? }` | PRs that modified a path |

Pick **Bitbucket Cloud or Bitbucket Server** for MVP — don't try to support both.

### 3.4 Reproduction (optional, behind a flag)

| Tool | Inputs | Output |
|---|---|---|
| `curl.replay` | `{ incident_id, env, confirm?: bool }` | Response status, headers, truncated body |

Hard rules:
- Defaults to env `dev` only. `tst`/`uat` requires `confirm: true`. `prod` is **denied** unless an explicit `INCOPS_ALLOW_PROD_REPLAY=true` env var is set on the MCP server, and even then only `GET`/`HEAD`.
- Strips and re-injects auth headers from a local secret store; never logs them.

### 3.5 Reporting

| Tool | Inputs | Output |
|---|---|---|
| `rootcause.write_report` | `{ incident_id, title, root_cause, fix_summary, affected_files?: string[], evidence?: [{kind, ref, note}] }` | `{ path: "docs/incidents/<id>-<slug>.md" }` |

Uses a fixed markdown template (see §6) so reports are consistent across incidents.

### 3.6 Handling `env: "local"` (localhost)

When the developer is reproducing an issue against their own machine, Splunk **will not have the exact log events** (localhost services don't forward to Splunk). The MCP handles this without putting that burden on the agent:

1. **`incident.start` detects `env: "local"`** and returns a `splunk_strategy` field that tells the agent which path to take:

   | Strategy | When chosen | What the agent does |
   |---|---|---|
   | `deployed_equivalent` | The error signature is generic enough that the *same bug* is likely reproducible in `dev`/`tst`. The MCP suggests a candidate env (configurable, defaults to `dev`). | Agent calls `splunk.search` etc. with `env: "dev"` and treats results as *evidence of the same class of issue*, not the exact session. |
   | `code_only` | The input is clearly local-only (e.g. references `localhost:3000`, dev-only feature flag, unmerged branch, file path under the workspace). | Agent skips Splunk entirely and works from the workspace + Bitbucket only. |
   | `direct` | Never returned when `env == "local"`. Reserved for deployed envs. |

2. **`splunk.search` rejects `env: "local"`** with a clear error telling the agent to pick a deployed env or switch to code-only mode. We do not silently rewrite the env — the agent decides.

3. **`curl.replay` allows `env: "local"` without confirmation.** Localhost is the safest target by definition.

4. **The root-cause report records both envs** when the deployed-equivalent strategy was used ("Reproduced locally; same signature observed in `dev` between 10:14–10:22Z").

The heuristics that pick the strategy in `incident.start`:
- URL contains `localhost`, `127.0.0.1`, `0.0.0.0`, or a private RFC1918 address → lean `code_only`.
- Stack trace contains workspace-local paths (matches `INCOPS_WORKSPACE`) → lean `code_only`.
- Error signature matches a known framework/library error or a generic HTTP 5xx with no local-only markers → lean `deployed_equivalent`.
- Tie-breaker: `deployed_equivalent`, because the cost of one extra Splunk search is low and finding a real production trace is high value.

This means the developer never has to remember to say *"but check Splunk in dev instead"* — they just say `env: local` and the MCP routes the agent correctly.

---

## 4. What the MCP server does *not* do

- Does not call an LLM itself. (Copilot is the LLM.)
- Does not edit source code or write tests. (Copilot does that natively in the workspace.)
- Does not run the build or execute tests. (Copilot triggers them via the IDE's terminal / task integration.)
- Does not commit, push, tag, or open PRs. (Developer does this after reviewing the diff.)
- Does not trigger CI/CD or deploy anywhere. (Out of scope; deployment stays with the developer.)
- Does not page anyone. (Out of scope for IDE-bound use.)
- Does not run in CI/CD or on a server. (It runs locally next to the IDE.)
- Does not silently filter or summarize Splunk/Bitbucket results — full data goes to the agent; progress goes to the developer.

---

## 5. Deployment & runtime

- **Language:** **Node.js 22 + TypeScript**, using the official `@modelcontextprotocol/sdk` package. Node is the right choice here because:
  - The Node MCP SDK is first-class and is what most IDE-side tooling targets in 2026.
  - Splunk and Bitbucket integrations are pure HTTP.
  - Distribution is trivial: `npm i -g incops-mcp` or `npx incops-mcp` on the developer's machine.
  - Matches your existing Node.js stack experience.
- **Transport:** stdio (the default for IDE-launched MCP servers). Copilot/Claude/Cursor all spawn the server as a child process.
- **Install:** `npm i -g incops-mcp` (or run via `npx` with no install), then add to the IDE's MCP config file:
  ```jsonc
  {
    "mcpServers": {
      "incops": {
        "command": "npx",
        "args": ["-y", "incops-mcp"],
        "env": {
          "SPLUNK_URL": "https://splunk.acme.com",
          "SPLUNK_TOKEN_FILE": "~/.incops/splunk.token",
          "BITBUCKET_BASE_URL": "https://bitbucket.acme.com",
          "BITBUCKET_TOKEN_FILE": "~/.incops/bitbucket.token",
          "INCOPS_WORKSPACE": "${workspaceFolder}",
          "INCOPS_LOCAL_EQUIVALENT_ENV": "dev"
        }
      }
    }
  }
  ```
- **Secrets:** read from files referenced by env vars (or OS keychain via `keytar`). Never inline in config.
- **State:** a per-workspace SQLite file at `.incops/state.db` (using `better-sqlite3`) for incident context, agent notes, cached Splunk results.
- **Project layout:**
  ```
  src/
    server.ts             # MCP stdio bootstrap
    tools/
      incident.ts         # incident.start / get / note
      splunk.ts           # splunk.search / get_trace / tail
      bitbucket.ts        # bitbucket.* tools
      curl.ts             # curl.replay
      report.ts           # rootcause.write_report
    adapters/
      splunkClient.ts
      bitbucketClient.ts
    core/
      env.ts              # env enum + local-strategy heuristics (§3.6)
      progress.ts         # notifications/progress + message helpers
      state.ts            # SQLite per-workspace store
      secrets.ts
  ```
---

## 6. The root-cause report template

`docs/incidents/<YYYY-MM-DD>-<id>-<slug>.md`:

```markdown
# Incident <id> — <title>

- **Environment:** uat   *(or `local` — with `dev` consulted as the deployed equivalent)*
- **Detected via:** curl / log paste / Splunk alert / manual
- **Affected service(s):** checkout-svc
- **Time window:** 2026-05-30T10:14:00Z → 10:22:00Z

## Symptom
<one-paragraph description of what the user saw>

## Root cause
<the actual cause, with citations to evidence>

## Evidence
- Splunk: `index=app sourcetype=checkout error` → 1,843 hits in 5 min ([query](#))
- Commit: `abc1234` "bump payment client timeout" introduced 4h before incident
- File: `services/checkout/src/payment-client.ts:42`

## Fix applied
- Edited: `services/checkout/src/payment-client.ts` (timeout 500ms → 2000ms + retry-with-jitter)
- Diff: see git status

## Verification
<how the fix was/should be verified>

## Follow-ups
- [ ] Add an alert on payment_p99 > 1s
- [ ] Add a runbook entry for this failure mode
```

A consistent template means future incidents become a searchable RAG corpus for the agent itself — a small but real network effect over time.

---

## 7. Build phases

| Phase | Deliverable | Demo-able outcome |
|---|---|---|
| 1 | MCP scaffold + `incident.start` + `rootcause.write_report` | "Paste a stack trace, get a templated `.md`" works without Splunk/Bitbucket |
| 2 | `bitbucket.get_file` + `search_code` + `recent_commits` | Agent can pull suspect file + recent commits, propose a fix, write report |
| 3 | `splunk.search` (summary mode) + `get_trace` | Agent can correlate code + logs across a time window |
| 4 | `curl.replay` (dev only) | Agent can reproduce the failure |
| 5 | Polish: truncation, caching, secrets, error messages, README + 3-min demo video | Shareable, install-and-go |

Phase 1–2 is the credibility threshold. Phase 3 is what makes it actually useful. Phase 4 is the "wow."

---

## 8. Honest risks & how we mitigate

| Risk | Mitigation |
|---|---|
| Splunk job latency feels slow in the agent loop | Async submit + poll; stream `notifications/progress` updates ("Job queued", "Running 3s", "Collected 1,200 events…") so the developer sees the wait is intentional |
| Long Splunk responses use a lot of context | Accepted by design — the agent is given the full data. The host (Copilot) manages its own context window. We do **not** silently truncate. |
| Developer doesn't know what's happening during long tool calls | Every tool emits `notifications/message` at start/finish and `notifications/progress` for multi-step work ("Searching Bitbucket…", "Reading 3 candidate files…", "Drafting root-cause report…") |
| Agent hits non-dev envs accidentally | `env` parameter required on every env-sensitive tool; `prod` denied unless explicit env var |
| Secrets leakage into tool responses | Strip known auth headers; allowlist response fields |
| Bitbucket Cloud vs Server API drift | Pick one for MVP; abstract behind a `BitbucketClient` interface for later |
| Copilot proposes a destructive fix | Developer reviews the diff, runs the app, and decides whether to commit. MCP exposes no commit/push/deploy tool. Same trust model as normal Copilot use. |

---

## 9. What to do next

Recommend we start with **Phase 1** end-to-end:
1. Scaffold the MCP server (Node, stdio transport).
2. Implement `incident.start` + `incident.get` + `rootcause.write_report` against a fake input.
3. Wire it into your VS Code Copilot config and verify the agent can call it.
4. Then layer Bitbucket (Phase 2) and Splunk (Phase 3) on top.

That gets us a real, working slice in a day or two, before any external API integration risk.
