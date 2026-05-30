# IncOps MCP

A **Model Context Protocol (MCP)** server that turns any MCP-capable AI coding agent (GitHub Copilot, Claude, Cursor, Continue, Windsurf…) into an **incident-triage assistant** that works inside the developer's IDE — using the team's existing **Splunk**, **Bitbucket**, and workspace as context.

Paste a stack trace / log line / failing curl plus an environment (`local` / `dev` / `tst` / `uat` / `prod`); the agent loops through IncOps MCP tools to find the cause, applies a fix + tests + build in the workspace, writes a root-cause `.md`, and hands off to you to verify and commit. IncOps **never commits, pushes, or deploys** — that stays with the developer.

> Full design and rationale: **[docs/SPEC.md](docs/SPEC.md)**

---

## Features

### Incident lifecycle
- **`incident.start`** — normalizes any raw input (curl, stack trace, free text) into a structured incident: service guess, error signature, trace id, HTTP method/URL/status, time window. Persists to a per-workspace SQLite store at `.incops/state.db`.
- **`incident.get`** / **`incident.note`** — resume an investigation across IDE sessions; the agent's notes survive restarts.
- **`local` environment routing** — when the developer is reproducing locally, IncOps returns a `splunk_strategy` (`code_only` or `deployed_equivalent`) so the agent knows whether to query a deployed env in Splunk or skip Splunk entirely. The dev never has to say "but check Splunk in dev instead."

### Splunk (full data, streaming progress)
- **`splunk.search`** — async job submit + poll, returns the **full** result set (no artificial cap unless `max_results` is set). 1,000+ events is normal and supported.
- **`splunk.get_trace`** — pulls all events for a `trace_id` / `traceparent`, ordered.
- **`splunk.tail`** — recent events over a short lookback window.
- Every long-running search emits MCP **`notifications/message`** updates while polling — *"Submitting Splunk search…", "Splunk job running 4s — 35%, 1,243 events so far…", "Splunk job done (4,812 events)"* — so the developer sees the wait is intentional.
- All three tools reject `env: "local"` with a clear error pointing the agent at `incident.start`'s `splunk_strategy`.

### Bitbucket (Cloud, read-only)
- **`bitbucket.search_code`**, **`bitbucket.get_file`** — search and fetch source at any ref.
- **`bitbucket.recent_commits`**, **`bitbucket.get_commit`** — commit history + full diff.
- **`bitbucket.get_pr`**, **`bitbucket.list_prs_touching`** — PR metadata, diffs, and "which PRs changed this file recently."
- Auth via bearer token or `user:app_password` (auto-detected). **No write tools** — IncOps never commits, opens PRs, or pushes.

### Reproduction
- **`curl.replay`** — re-executes an HTTP request from a curl string or a stored incident. Env-gated:
  - `local` / `dev` → free
  - `tst` / `uat` → requires `confirm: true`
  - `prod` → denied unless `INCOPS_ALLOW_PROD_REPLAY=true` on the server, and even then **GET/HEAD only**
- Auth/cookie/api-key headers are stripped before sending and reported in `stripped_headers`.

### Root-cause reporting
- **`rootcause.write_report`** — writes a templated markdown file to `docs/incidents/<date>-<id>-<slug>.md` in the workspace with sections for root cause, fix summary, affected files, evidence, verification, and follow-ups. Over time these become a searchable corpus of past incidents.

### Design properties
- **Headless, stdio-based MCP server** — runs locally next to the IDE, spawned by the agent client.
- **Per-workspace state** in SQLite (WAL) — investigations resume across sessions.
- **Strict scope:** no LLM calls inside the server, no code edits, no git writes, no CI triggers, no deploys. The host agent (Copilot/Claude/Cursor) owns the reasoning loop and the workspace edits; IncOps is the tool layer.
- **TypeScript with `strict` + `noUncheckedIndexedAccess`**, zod-validated tool inputs.

---

## Getting started

### Requirements
- **Node.js 22+**
- A Bitbucket Cloud workspace + access token (workspace or repository access token recommended)
- A Splunk instance + bearer auth token (`/services/search/jobs` REST API access)
- An MCP-capable AI agent client (VS Code Copilot, Claude Desktop, Cursor, etc.)

### 1. Build the server

```powershell
git clone <your fork> incops-mcp
cd incops-mcp
npm install
npm run build
```

This produces `dist/server.js`, runnable directly with `node`.

### 2. Provide credentials

All configuration — URLs, workspace, tokens — is read from environment variables. Nothing is hardcoded in the source. The server auto-loads a `.env` file at startup (see `src/core/bootstrap.ts`).

**Recommended: copy the template and fill it in.**

```powershell
Copy-Item .env.example .env
# then edit .env and set BITBUCKET_*, SPLUNK_*, etc.
```

`.env` lookup order (first existing wins):

1. `$INCOPS_ENV_FILE` (explicit override)
2. `$INCOPS_WORKSPACE/.env`
3. `<current working directory>/.env`
4. The server's own directory (one level above `dist/`)

Tokens themselves can live inline in the `.env` (`BITBUCKET_TOKEN=...`) or in separate files referenced from it (`BITBUCKET_TOKEN_FILE=~/.incops/bitbucket.token`). Inline wins when both are set. Token files are recommended so the token isn't duplicated across `.env` files.

```powershell
# Optional: keep tokens out of .env entirely
New-Item -ItemType Directory -Path "$HOME\.incops" -Force | Out-Null
Set-Content "$HOME\.incops\bitbucket.token" "your-bitbucket-token"   # or "user:app_password"
Set-Content "$HOME\.incops\splunk.token"    "your-splunk-bearer-token"
```

> **Never commit `.env` or token files.** Both `.env` and `.env.*` are already in `.gitignore`.

### 3. Wire into your AI agent

The MCP client (VS Code Copilot / Claude / Cursor / …) spawns the server as a child process. You can either:

- **Use `.env` only** — point the client at the server with just `command`/`args`; everything else comes from the `.env` discovered via the lookup order above. Simplest.
- **Override per-client in the MCP config** — explicit `env` entries in the client config take precedence over `.env` for that client. Useful when one machine talks to several Bitbucket/Splunk tenants.

**VS Code (GitHub Copilot agent mode)** — create `.vscode/mcp.json` in any workspace where you want IncOps available:

```jsonc
{
  "servers": {
    "incops": {
      "type": "stdio",
      "command": "node",
      "args": ["d:/ProjectIdeas/IncOps/dist/server.js"],
      "env": {
        // Optional — only needed to override .env per-workspace.
        // Real URLs and tokens belong in your .env file.
        "INCOPS_WORKSPACE": "${workspaceFolder}"
      }
    }
  }
}
```

**Claude Desktop** — same shape under `mcpServers` in `claude_desktop_config.json`.
**Cursor / Continue / Windsurf** — same shape in their respective MCP config files.

Restart the agent client; you should see 14 tools available under the `incops` server.

### 4. Use it

In an agent chat, paste a real incident with an environment. Examples:

> *Triage this. `env=uat`*
> ```
> GET https://api.acme.com/checkout/v2/orders → 500
> trace-id: 7b3a9c1e-...
> "Timeout waiting for payment-svc"
> ```

> *`env=local` — reproduce and find the bug.*
> ```
> curl -X POST http://localhost:3000/api/charge -H "Content-Type: application/json" -d '{"amount":100}'
> TypeError: Cannot read properties of undefined (reading 'currency')
>   at chargeHandler (src/routes/charge.ts:42)
> ```

The agent will call `incident.start`, then loop through Splunk and/or Bitbucket tools, write the fix + tests in the workspace, run the build, call `rootcause.write_report`, and ask you to verify.

---

## Configuration reference

| Variable | Purpose | Default |
|---|---|---|
| `INCOPS_WORKSPACE` | Workspace root (where `.incops/state.db` and `docs/incidents/` live) | `process.cwd()` |
| `INCOPS_LOCAL_EQUIVALENT_ENV` | Env consulted in Splunk when investigating a `local` incident | `dev` |
| `INCOPS_ALLOW_PROD_REPLAY` | Permit `curl.replay` against `prod` (GET/HEAD only) | unset (denied) |
| `BITBUCKET_BASE_URL` | Bitbucket API base | `https://api.bitbucket.org/2.0` |
| `BITBUCKET_WORKSPACE` | Default workspace slug | _required if a tool call omits it_ |
| `BITBUCKET_TOKEN` / `BITBUCKET_TOKEN_FILE` | Bearer token, or `user:app_password` for Basic | one of them required |
| `SPLUNK_URL` | Splunk REST endpoint (e.g. `https://splunk.acme.com:8089`) | _required_ |
| `SPLUNK_TOKEN` / `SPLUNK_TOKEN_FILE` | Splunk bearer token | one of them required |

---

## Tool catalog

| Tool | Purpose |
|---|---|
| `incident.start` | Normalize raw input → structured incident; pick Splunk strategy for `local` |
| `incident.get` | Retrieve a stored incident + notes |
| `incident.note` | Append a note to an incident (agent scratchpad, persisted) |
| `rootcause.write_report` | Write `docs/incidents/<date>-<id>-<slug>.md` |
| `splunk.search` | Full-result Splunk search with progress streaming |
| `splunk.get_trace` | All events for a trace id, ordered |
| `splunk.tail` | Recent events over a short window |
| `bitbucket.search_code` | Code search in a workspace |
| `bitbucket.get_file` | File contents at a ref |
| `bitbucket.recent_commits` | Commit history, optional path/branch filter |
| `bitbucket.get_commit` | Commit metadata + diff |
| `bitbucket.get_pr` | PR metadata + diff |
| `bitbucket.list_prs_touching` | PRs whose diff modifies a path |
| `curl.replay` | Env-gated HTTP replay (strips auth headers) |

---

## Project layout

```
src/
  server.ts              MCP stdio bootstrap
  core/
    env.ts               env enum + local-strategy heuristics
    state.ts             SQLite store (.incops/state.db)
    secrets.ts           token loader (env var or file)
    progress.ts          notifications/message helper
  adapters/
    bitbucketClient.ts   Bitbucket Cloud REST v2
    splunkClient.ts      Splunk job submit + poll + stream
  tools/
    incident.ts          incident.start / get / note
    report.ts            rootcause.write_report
    bitbucket.ts         6 Bitbucket tools
    splunk.ts            3 Splunk tools
    curl.ts              curl.replay
```

---

## Stack

Node.js 22 · TypeScript · `@modelcontextprotocol/sdk` · Splunk REST API · Bitbucket Cloud REST v2 · SQLite (`better-sqlite3`) · zod
