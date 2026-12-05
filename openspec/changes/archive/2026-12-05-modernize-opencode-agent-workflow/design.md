# Design

## Context

- The workspace runs OpenCode `v2.4.0` with the `opencode-go` provider. All paid Go models share one 5-hour, weekly, and monthly allowance, so switching paid models does not create a second budget.
- `.opencode/opencode.json` and `.opencode/agents/*.md` still use V1 fields (`agents`, `permission`, `tools`, `instructions_file`) and Mistral model IDs. V2 ignores those fields, which is why the project agents are not reliably active today.
- OpenCode is also used for work on this machine. Every asset and every change in this design must stay inside this repository; global configuration and global installs are out of scope.
- The fallback plugin runs in the OpenCode server and targets the plugin API shipped with `v2.4.0`. It can route a request to another model only within the same provider, which is sufficient because every profile model belongs to `opencode-go`.

## Goals

- Make the project agents valid, visible, and correctly routed under OpenCode V2.
- Keep orchestration, research, frontend, backend, and test work in separate, permission-bounded roles.
- Detect an exhausted shared Go allowance, move every profile-routed role to Beam Contributor, disclose the privacy and reset implications, and restore the robust profile only after a confirmed reset.
- Keep a user's manual model selection authoritative and never rewrite agent or OpenCode configuration to represent transient profile state.
- Install the selected AI Hero skills project-locally and make them discoverable without network access.
- Move one approved OpenSpec change and its session into one worktree without leaving a duplicate active change behind.

## Non-Goals

- Changing application runtime behavior, APIs, schemas, database migrations, or deployment.
- Adding another model provider or routing across providers.
- Predicting usage or optimizing model cost before a limit is reached.
- Committing, pushing, publishing, or archiving without separate approval.
- Modifying global OpenCode configuration, global skills, or global npm packages.

## Decisions

### D1. Agent topology and ownership

| Agent          | Mode       | Robust model                     | Primary scope                                      |
| -------------- | ---------- | -------------------------------- | -------------------------------------------------- |
| `orchestrator` | `primary`  | `opencode-go/deepseek-v4.1-flash#max` | workflow config, specs, integration, verification |
| `researcher`   | `subagent` | `opencode-go/hy4-flash#high`     | read-only analysis, cited research reports         |
| `frontend`     | `subagent` | `opencode-go/hy4-flash#high`     | `mobile/**`                                        |
| `backend`      | `subagent` | `opencode-go/hy4-flash#high`     | `backend/**`                                       |
| `tester`       | `subagent` | `opencode-go/hy4-flash#high`     | test files, test configuration, verification       |

- `orchestrator` is the `default_agent` and the only agent allowed to launch subagents.
- `mobile-dev`, `backend-dev`, and `test-engineer` are deleted, not aliased. The new IDs are the only selectable specialists.
- "Production code" in the orchestration spec is interpreted as application code under `backend/`, `mobile/`, and `shared/`. `.opencode/**` is workflow infrastructure and is authored by the orchestrator. Assigning the plugin to `backend` was rejected because it would widen the backend agent's application ownership and couple product work to tooling work.
- The orchestrator keeps broad edit access because it must be able to make trivial direct fixes and integrate cross-cutting changes. Its "no production code during OpenSpec implementation" rule is enforced by the prompt, task ownership, and review rather than by permissions, because static permissions cannot distinguish a trivial fix from an OpenSpec task.

### D2. OpenCode V2 configuration and permissions

`.opencode/opencode.json` keeps only global settings:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "default_agent": "orchestrator",
  "worktree": { "directory": ".worktrees" },
  "mcp": {
    "servers": {
      "gitHub_personal": { "...": "preserved as-is" },
      "metro-mcp": { "...": "preserved as-is" },
      "expo": { "...": "preserved as-is" }
    }
  },
  "permissions": [ /* shared guardrails */ ]
}
```

- The `agents` map and `instructions_file` are removed. Each agent is a Markdown file with `description`, `mode`, `model`, and ordered `permissions`.
- Model strings use `provider/model#variant`, for example `opencode-go/deepseek-v4.1-flash#max`.
- Permissions use V2 rules `{ action, resource, effect }` with last-match-wins. Broad rules come first, exceptions after.
- Because the base policy allows everything, every specialist starts with `edit *` → `deny` and then allows its scope.

| Agent          | Edit rules                                                                                                   | Shell rules                                                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `orchestrator` | allow `*`                                                                                                    | ask `*`; allow read-only git/rg/ls; ask for `git worktree *`, `git commit *`, `git push *`, `mv *`, package installs        |
| `researcher`   | deny `*`; allow `docs/research/**`, `openspec/changes/*/research/**`                                         | deny `*`; allow `git log *`, `git show *`, `git diff *`, `git status *`, `rg *`, `ls *`, `find *`                            |
| `frontend`     | deny `*`; allow `mobile/**`, `shared/**`                                                                     | deny `*`; allow `npm *`, `npx *`, `yarn *`, `node *`, `git status *`, `git diff *`, `mobile/android/gradlew *`               |
| `backend`      | deny `*`; allow `backend/**`, `shared/**`                                                                    | deny `*`; allow `mvn *`, `./mvnw *`, `java *`, `git status *`, `git diff *`                                                  |
| `tester`       | deny `*`; allow `mobile/__tests__/**`, `mobile/**/*.test.*`, `mobile/**/*.spec.*`, `shared/**/*.test.*`, `shared/**/*.spec.*`, `backend/src/test/**`, `.opencode/plugins/model-fallback/test/**`, `mobile/jest.config.js`, `mobile/jest.setup.js` | deny `*`; allow `npm test *`, `npm run test *`, `npm run typecheck *`, `npm run lint *`, `npx jest *`, `npx tsc *`, `mvn test *`, `mvn -q test *`, `mvn verify *`, `./gradlew *test*`, `node --test *`, `git status *`, `git diff *` |

- All four specialists deny `subagent *` so only the orchestrator delegates.
- All agents keep the inherited `.env` read approval and add `external_directory` guardrails for global OpenCode and home configuration paths.
- Shell allowlists are a mitigation, not a proof: a permitted package-manager command can still write files. The design accepts this residual risk and keeps the allowlists narrow.
- Shared contract files (`shared/**`) are outside both application scopes. Frontend and backend may technically edit them so an explicit assignment can be executed, but the orchestrator assigns each shared file to exactly one implementation agent per task. The specialist prompts restate that rule; the permission is what makes the explicit assignment possible.

### D3. Fallback plugin package

```text
.opencode/plugins/model-fallback/
├── package.json          # name, type: module, exports "." -> src/index.ts
├── package-lock.json
├── tsconfig.json
├── src/
│   ├── index.ts          # Plugin.define + setup/cleanup
│   ├── profiles.ts       # robust/free/alternative tables + resolution
│   ├── guards.ts         # shared unknown-to-record guard
│   ├── state.ts          # storage schema and safe reads
│   ├── classify.ts       # GoUsageLimitError and model-specific classification
│   ├── resolve.ts        # model-resolve request handling
│   ├── retry.ts          # retry decisions and one-shot alternatives
│   ├── usage.ts          # usage endpoint client
│   ├── notify.ts         # synthetic warnings + dedupe
│   └── commands.ts       # /model-fallback actions
└── test/                 # node:test unit, integration, and independent verification suites
```

- `.opencode/plugins/model-fallback/` is an immediate plugin package directory, so OpenCode discovers it automatically. No `plugins` entry is required.
- `@opencode/plugin` is pinned to exactly `2.4.0` to match the running server. The package has its own lockfile and `node_modules`; the root workspace does not own these dependencies.
- `src/index.ts` exports `Plugin.define({ id: "fitnessapp.model-fallback", setup })`. Setup registers the model-resolve hook, the retry hook, the command transform, and one event subscription, then returns a cleanup function that aborts the subscription and disposes registrations.
- Startup compares `ctx.app.version` with `2.4.x`. A mismatch logs a warning and continues; the plugin must not prevent OpenCode from starting.
- Tests run with Node 26's built-in TypeScript support (`node --test test/*.test.ts`). The code avoids non-erasable TypeScript syntax, and `tsconfig.json` sets `erasableSyntaxOnly`.

### D4. Role routing

```ts
const ROBUST = {
  orchestrator: { providerID: "opencode-go", id: "deepseek-v4.1-flash", variant: "max" },
  researcher:   { providerID: "opencode-go", id: "hy4-flash", variant: "high" },
  frontend:     { providerID: "opencode-go", id: "hy4-flash", variant: "high" },
  backend:      { providerID: "opencode-go", id: "hy4-flash", variant: "high" },
  tester:       { providerID: "opencode-go", id: "hy4-flash", variant: "high" },
}

const FREE = {
  orchestrator: { providerID: "opencode-go", id: "beam-contributor", variant: "max" },
  researcher:   { providerID: "opencode-go", id: "beam-contributor", variant: "high" },
  frontend:     { providerID: "opencode-go", id: "beam-contributor", variant: "high" },
  backend:      { providerID: "opencode-go", id: "beam-contributor", variant: "high" },
  tester:       { providerID: "opencode-go", id: "beam-contributor", variant: "high" },
}

const ALTERNATIVE = {
  orchestrator: { providerID: "opencode-go", id: "kimi-k3.1-pro", variant: "max" },
}
```

The `experimental.model.resolve` hook is registered with `{ providerID: "opencode-go" }` and resolves in this order:

1. A manual model recorded for the session → leave the model untouched.
2. Free profile active → use the role's Beam model. When Beam is unavailable, route the affected request to Beam, report the blocked state, and never fall through to the paid robust model.
3. A live model-specific alternative for the role → use it.
4. Otherwise → use the robust model.

- The hook mutates only the request's `model`; it never calls `session.switchModel`, so the session's stored selection and the configuration files stay unchanged.
- Every profile model is in `opencode-go`, satisfying the same-provider constraint.
- Unmanaged agents (`build`, `plan`, hidden maintenance agents) are left untouched. This is intentional: the project workflow uses `orchestrator`, and silently rerouting unrelated agents would be surprising.
- The hook runs for all request kinds. Only the five managed agent IDs are routed; maintenance requests that carry a maintenance agent ID are left untouched.

### D5. Profile state and persistence

`ctx.storage` holds three key families:

```text
model-fallback/profile
  { version: 1, mode: "robust" | "free", source: "auto" | "user",
    meter?: "rolling" | "weekly" | "monthly", resetAt?: string,
    activatedAt?: string }

model-fallback/manual/<sessionID>
  { model: { providerID, id, variant? }, at: string }

model-fallback/notice/<key>
  { at: string }
```

- Reads validate the shape and version. Missing, unknown, or corrupt values fall back to the robust profile and emit one warning rather than throwing.
- The profile is written on activation, restoration, and explicit commands, and is read on every model resolution. It survives an OpenCode restart.
- Manual entries are removed when the session is deleted and when `/model-fallback auto` runs for that session.
- If storage turns out to be location-scoped, a worktree starts robust and the next shared-limit failure re-activates free mode. That is acceptable and is covered by a verification task; the plugin must not write profile state into tracked repository files.

### D6. Manual model selection

- The plugin subscribes to `session.model.selected`. An event with a defined `previous` model is treated as a user selection and stored under `model-fallback/manual/<sessionID>`.
- An event with no `previous` is initialization and is ignored.
- A `session.agent.selected` event sets a short suppression window for that session, because switching agents can also change the stored model. The next model-selected event inside that window is not treated as manual.
- When the manual session is the orchestrator, the plugin emits one notice explaining that specialists still follow the shared profile and that `/model-fallback status` shows the project-wide state.
- `/model-fallback auto` removes the session's manual entry and returns it to the active shared profile.

### D7. Failure classification

The retry hook reads `error.response.body` when present and parses it as JSON.

| Signal                                                                 | Classification            | Action                                                                 |
| ---------------------------------------------------------------------- | ------------------------- | ---------------------------------------------------------------------- |
| `body.error.type === "GoUsageLimitError"`                               | Shared allowance exhausted | Activate free profile for the named meter, notify, retry on Beam       |
| `body.error.metadata.limitName` in `5 hour`, `weekly`, `monthly`        | Shared allowance exhausted | Same as above, mapping the name to `rolling`, `weekly`, or `monthly`   |
| `error.type === "GoUsageLimitError"`                                    | Shared allowance exhausted | Same as above                                                          |
| `body.error.type === "EntitlementError"` or HTTP 401/403 without a limit | Configuration/entitlement | Do not switch models; report blocked state and stop retrying           |
| Other 4xx/5xx, or a 429 the usage endpoint does not confirm              | Model-specific            | Use the documented paid alternative once when the role has one; otherwise report |

- `error.retryAfterMs` becomes the fallback `resetAt` when the usage endpoint has not answered yet.
- An ambiguous 429 triggers one throttled usage check. If any meter is `rate-limited`, it is shared; otherwise it is model-specific.
- Shared-limit retry: activate free mode, then set `decision = { retry: true, delay: 0 }` so the same request is resolved again and routed to Beam.
- Model-specific retry: only `orchestrator` has an alternative (`kimi-k3.1-pro#max`) and only while the automatic robust profile is active. The plugin records a short-lived alternative, emits a substitution notice, and retries once. A second failure stops and reports. Free or user-forced profiles never substitute a paid model.
- Manual sessions and user-forced profiles stop automatic retry without changing their model or profile. A confirmed shared limit may still activate free mode for non-manual sessions only when the active profile is automatic robust.
- Blocked free mode routes the affected request to Beam and reports; it never leaves the paid robust model in place.
- `EntitlementError` never produces a paid alternative and never activates free mode, because the cause is workspace configuration rather than exhausted usage.

### D8. Usage endpoint and restoration

- `GET https://opencode.ai/inference/go/v1/usage` with the credential resolved from `ctx.integration.connection.active("opencode")` and `ctx.integration.connection.resolve(connection)`.
- Response shape:

```json
{
  "usage": {
    "rolling": { "status": "rate-limited", "percent": 100, "resetsAt": "2026-12-04T17:32:57.000Z" },
    "weekly":  { "status": "ok", "percent": 40, "resetsAt": "2026-12-07T00:00:00.000Z" },
    "monthly": { "status": "ok", "percent": 20, "resetsAt": "2027-01-01T00:00:00.000Z" }
  }
}
```

- Responses are cached for 60 seconds. Restoration checks are additionally throttled to once every 5 minutes per process.
- While free mode is active, a request first checks whether `now >= resetAt` (or `resetAt` is unknown). If so, it calls the usage endpoint:
  - all meters `ok` → restore robust, persist, notify;
  - any meter `rate-limited` → stay free, update `meter`/`resetAt`, notify only if the reset time changed;
  - endpoint unavailable, unauthorized, or malformed → stay free and notify that automatic restoration is pending.
- Restoration never runs for `source: "user"` profiles created by `/model-fallback free`. It also never changes a session with a manual model entry.
- A restored profile is written to storage before the next model resolution, so the next request uses the robust model. Restoration clears all one-shot model alternatives; activating free mode clears them too.

### D9. User-visible warnings

- Warnings are delivered with `ctx.session.synthetic({ sessionID, text, description, delivery: "queue", resume: false })`. Synthetic messages are durable, visible in every client, and do not start an extra model turn.
- A server-side `console.warn` mirrors each warning for non-TUI clients and logs.
- The fallback warning contains: the exhausted meter, its reset time in local time and UTC, the active free models, the fact that Beam Contributor trains on request data with 30-day retention, and the `/model-fallback` recovery commands.
- Notice keys (`model-fallback/notice/...`) deduplicate repeated warnings. The key includes the meter and reset timestamp, so a new window produces a new warning.
- A TUI toast was rejected because the server plugin API has no event-publish method; `tui.toast.show` is a TUI-side event, not a server plugin capability.

### D10. Profile commands

The plugin registers one command, `/model-fallback`, through `ctx.command.transform`. Its argument selects the action:

| Argument  | Effect                                                                                                                 |
| --------- | ---------------------------------------------------------------------------------------------------------------------- |
| `status`  | Reports profile mode, source, meter, reset time, manual sessions, and the last known usage percentages                  |
| `auto`    | Clears the current session's manual model and one-shot alternatives, then returns the profile source to `auto`; the active shared mode still applies |
| `free`    | Forces the free profile for all roles and marks the source `user`; automatic restoration and paid alternatives stay off; warns about Beam privacy |
| `robust`  | Forces the robust profile, clears fallback state and the fallback notice key, and warns that an exhausted allowance will fail until it resets; automatic fallback stays off until another profile action |

- Commands execute directly in the plugin; they do not require a model turn.
- Unknown arguments return the usage summary and the valid actions.

### D11. Project-local skills

- Install the twelve required skills with the local CLI, using `--copy` and no global flag:

```bash
npx --yes skills@1.10.1 add mattpocock/skills -a opencode \
  -s grill-me -s grilling -s research -s codebase-design \
  -s improve-codebase-architecture -s tdd -s diagnosing-bugs \
  -s code-review -s handoff -s writing-for-agents -s retro \
  -s setup-matt-pocock-skills -y --copy
```

- The CLI writes `.agents/skills/<id>` and `skills-lock.json`. Each installed directory is then moved to `.opencode/skills/<id>`, which is the higher-precedence project source and keeps one canonical skill root. `skills-lock.json` stays at the repository root as the provenance and version record.
- Updates re-run the CLI and repeat the move. A short note in `AGENTS.md` documents this so a future update does not silently leave two copies.
- Upstream skill bodies are kept verbatim. When a skill asks for generic parallel subagents, the orchestrator maps that work to the four project specialists or performs it sequentially; it does not launch arbitrary built-in agents.

### D12. Worktree handoff

Preconditions: artifacts validate, the user approves the complete set, the canonical checkout is clean, and the user confirms the worktree action just in time.

1. `git worktree add .worktrees/<change> -b openspec/<change>` from the current HEAD.
2. Record a SHA-256 manifest of `openspec/changes/<change>`.
3. Remove the worktree's committed copy of the change directory, then move the canonical directory into the worktree. This avoids a nested directory and leaves exactly one active copy.
4. Recompute the manifest in the worktree and compare. Abort and restore the canonical copy if it differs.
5. Move the session with `POST /api/session/{sessionID}/move` and body `{ "directory": "<absolute worktree path>" }`, using `opencode api post` or the harness session-move action. Verify the session's working directory before any implementation work.
6. Report that the canonical checkout now shows the moved change as uncommitted deletions. Do not commit, push, or archive without separate approval.

- If worktree creation fails, nothing is moved.
- If the change-directory move fails, restore the canonical location and stop.
- If the session move fails, keep the change in the worktree but do not begin implementation until the user reopens the session there or approves a retry.
- `.worktrees` is already ignored. Branch naming is `openspec/<change>`.

### D13. Repository instructions and tracking

- `AGENTS.md` is rewritten around the V2 workflow: planning threshold, proposal grill, artifact approval, worktree confirmation, specialist ownership, verification, release grill, and archival.
- The OpenSpec ignore rule for `tasks.md` is removed so task state is versioned with the change.
- `.opencode/plugins/*/node_modules/` is added to `.gitignore`; `skills-lock.json` is tracked.
- Stale Mistral, Windows-path, and V1 guidance is removed rather than kept as historical notes.

### D14. Verification strategy

- Unit tests cover classification fixtures, profile resolution, storage corruption, usage parsing, restoration decisions, notice deduplication, and command parsing. Tests use fake contexts and mocked `fetch`; they never call the live Go API.
- `tsc --noEmit` and `node --test` run in the plugin package.
- Tester-owned tests are written independently from the implementation tests and must fail when routing or warning behavior regresses.
- Permission boundaries are checked by attempting denied operations: tester edits a production file, frontend edits a backend file, researcher edits code, and a specialist launches a subagent.
- A manual smoke test forces free mode, verifies the warning content, runs `status`, restarts OpenCode, and confirms the free profile persists. Restoration is tested with a mocked usage response so the real allowance is not consumed.
- `openspec validate "modernize-opencode-agent-workflow" --strict` and `openspec status` are the final artifact checks.
- Results are recorded in `verification.md` inside the change directory, so the evidence travels with the worktree and the release gate can review it.

## Risks and Trade-offs

| Risk                                                        | Mitigation                                                                                                   |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Experimental hooks change in a future OpenCode release      | Pin `@opencode/plugin@2.4.0`, check `ctx.app.version` at startup, and keep the plugin isolated               |
| False positive on a shared-limit error                      | Confirm ambiguous 429s with the usage endpoint before switching profiles                                     |
| Beam Contributor privacy and availability                   | Warn explicitly on every activation; treat missing Beam or `EntitlementError` as a blocked state             |
| Manual selection detection mistakes an agent switch         | Suppress the model-selected event immediately after `session.agent.selected`                                 |
| Storage is location-scoped and a worktree loses free mode   | Accept a fresh robust start in the worktree; the next limit re-activates fallback                            |
| Shell commands bypass edit scopes                           | Narrow shell allowlists per role; accept residual risk because package managers can write                    |
| Moving the change dirties the canonical checkout            | Report the uncommitted deletions and require separate approval before any commit                             |
| Upstream skills overwrite local adaptations on update       | Keep skills verbatim, put local policy in `AGENTS.md` and agent prompts, and document the update procedure    |

## Migration Plan

1. Create the worktree and move the approved change and session.
2. Build the plugin package and its unit tests; typecheck and test locally.
3. Migrate `.opencode/opencode.json` and rewrite the five agent files; remove legacy agents.
4. Install and relocate the twelve skills; replace the stale delegation skill with the new workflow skill.
5. Rewrite `AGENTS.md` and update `.gitignore`.
6. Run independent tester verification, permission checks, and the fallback smoke test.
7. Run the release grill, obtain approval, and archive the change.

## Open Questions

None blocking. The following interpretations are presented for approval with the artifacts:

- The proposal says "two primary-capable agents", while the orchestration spec requires exactly four subagents. This design defines one primary (`orchestrator`) plus four subagents, which matches the spec and the default-agent requirement.
- The orchestrator authors `.opencode/**` workflow code; "production code" means application code under `backend/`, `mobile/`, and `shared/`.
- Skills are canonical under `.opencode/skills` after the CLI copies them to `.agents/skills`.
- Upstream skills stay verbatim; generic subagent instructions map to the four project specialists.
- The worktree branch is named `openspec/<change>`.
