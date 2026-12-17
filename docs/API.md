# labber-pve API

Everything the dashboard does goes through `/api`. Scripts, CI and AI agents
(for example MCP tools that wrap these routes) use the same routes with a
**personal API token**.

## Authentication

Create a token in the dashboard: user menu → **api & tokens** → *Your API
tokens*. It is shown once.

```
curl -H "Authorization: Bearer lbp_<id>_<secret>" https://labber.example/api/status
```

- A token acts as **you, with your role** (read-only, operator, admin). Every
  route checks the role exactly as for a signed-in browser
  (`lib/access/policy.js`); a missing role answers `403` naming the role needed.
- Lifetime: up to **90 days** for local accounts (role read live on every call,
  so a role change or removal applies at once), up to **7 days** for RADIUS
  users (the role the RADIUS server gave when the token was made, which labber
  cannot re-check without the password, so the window is kept short). Turning RADIUS
  off stops RADIUS users' tokens. Removing a user revokes their tokens.
- A token cannot create tokens, and never gets a cookie session.
- Everything a token changes is in the activity log under its owner's name.
- The **device relay** (`/api/relay/<lab>/<node>/...`, docs/ADVANCED.md) is
  separate: its own `X-Labber-Relay-Token`, because the request's
  `Authorization` header goes to the device.

`:name` is a lab name, `edge-f5-ha` or `edge-f5-ha.lab.yml` (operations and
console accept both; the older routes want the `.lab.yml` file name).

## Look (every role)

| Route | Returns |
|---|---|
| `GET /api/me` | who the token is: `username`, `role`, `source` |
| `GET /api/status` | every lab file; deployed ones with each node's `status`, `kind`, `vmid`, `mgmtIp`, `mgmtPort`, `managed`, plus the lab's `reservation` |
| `GET /api/stats` | Proxmox CPU, memory, disk, and whether Proxmox is reachable |
| `GET /api/labs` / `GET /api/labs/:file` | lab files / one lab's YAML |
| `GET /api/labs/:file/topology` | nodes and links for drawing |
| `GET /api/checkpoints` | checkpoints of every lab |
| `GET /api/checkpoints/:file/history` | past checkpoint operations |
| `GET /api/labs/:name/operations?since=N` | the lab's latest operation: `action`, `user`, `running`, `result` (`exitCode`, `error`), `lineCount`, and up to 500 output `lines` from line `N` |
| `GET /api/runbooks`, `GET /api/runs`, `GET /api/runs/:id` | runbooks, recent runs, one run with its events |
| `GET /api/about` | version, build commit, running since |

## Act

### Lab operations (operator)

```
POST /api/labs/:name/operations   {"action": "<action>", "options": {...}}
→ 202 with the operation (follow it with GET .../operations?since=N)
→ 409 if the lab already has one running
```

| action | options |
|---|---|
| `deploy`, `destroy`, `update`, `bootstrap` | none |
| `checkpoint` | `name`, `mode`: `exact` (snapshot with RAM), `clean` (shut down first), `backup` (vzdump archive; `storage`, `vzMode`) |
| `checkpoint-rollback` | `name` |
| `checkpoint-delete` | `names`: list |
| `checkpoint-retry` | `name` (only the nodes that failed) |

Poll `GET /api/labs/:name/operations?since=<lineCount you have>` every few
seconds until `running` is false; `result.exitCode` 0 is success.

### Power (operator)

```
POST /api/labs/:file/power                {"action": "start" | "stop"}   (stop is graceful)
POST /api/labs/:file/nodes/:node/power    {"action": "start" | "stop"}
```

### Console commands (every role)

```
POST /api/labs/:name/nodes/:node/console
{"commands": ["show version"], "expect": "#\\s*$", "timeoutSeconds": 30, "settleSeconds": 2, "wake": true}
→ {"screen": "...", "results": [{"command", "output", "matched"}]}
```

- `wake` (default true) presses Enter first and returns the current `screen`,
  so you can see whether it is at a login prompt or a shell.
- Each command is typed, then labber waits for `expect` (case-insensitive
  regex, usually the prompt) or, without it, for `settleSeconds` of silence.
  `matched` is false when `expect` did not appear in `timeoutSeconds`.
- Limits: 50 commands, 2000 characters each, `expect` up to 200 characters, 300 s timeout.
- `409` with `holder` when a person has that console open or a runbook is
  driving it: labber never types over them.
- Commands are not logged (they may hold passwords); the activity log records
  only that a console command ran, by whom, on which node.

### Runbooks (operator)

```
POST /api/runs   {"name": "...", "version": "1.0", "inputs": {"target": {"lab": "x.lab.yml", "node": "fw1"}}}
```

### Reservations (operator)

```
POST /api/labs/:file/reservation    {"note": "...", "hours": 4}
DELETE /api/labs/:file/reservation
```

### Backups (admin)

```
GET  /api/backup        settings (no secrets) and the last result
POST /api/backup/run    back up now (labs, runbooks, settings, activity to Git)
```

## Errors

JSON `{"error": "..."}` with `400` (bad input), `401` (no or bad token),
`403` (role), `404` (unknown lab/node), `409` (busy: operation running or
console in use), `5xx` (Proxmox or the device failed).
