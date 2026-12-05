# Tasks

## 1. Handoff

- [x] 1.1 Create the worktree and move the approved change and session
  - Owner: orchestrator
  - Depends: user approval of all artifacts and just-in-time worktree confirmation
  - Verify: `git worktree list` shows `.worktrees/modernize-opencode-agent-workflow`; the change directory exists only there; the session's working directory is the worktree

- [x] 1.2 Record baseline verification results before any edit
  - Owner: tester
  - Depends: 1.1
  - Verify: baseline results for `mobile` tests/lint, `shared` tests/typecheck, and `backend` tests are recorded in `verification.md` in the change directory

## 2. Fallback Plugin

- [x] 2.1 Scaffold the local plugin package
  - Owner: orchestrator
  - Depends: 1.1
  - Verify: `.opencode/plugins/model-fallback/package.json` pins `@opencode/plugin` to `2.4.0`; `npm install` creates a local lockfile; `npx tsc --noEmit` passes on the skeleton

- [x] 2.2 Implement the profile tables and resolution order
  - Owner: orchestrator
  - Depends: 2.1
  - Verify: unit tests cover robust, free, alternative, manual, and unknown-agent resolution

- [x] 2.3 Implement the durable profile and manual-override store
  - Owner: orchestrator
  - Depends: 2.1
  - Verify: tests cover round-trip persistence, version mismatch, corrupt values, missing keys, and manual-entry cleanup

- [x] 2.4 Register the model-resolve hook
  - Owner: orchestrator
  - Depends: 2.2, 2.3
  - Verify: a fake resolve event receives the expected model for each profile; a manual session is untouched; a non-`opencode-go` selection is untouched

- [x] 2.5 Implement failure classification and the retry hook
  - Owner: orchestrator
  - Depends: 2.2, 2.3
  - Verify: fixtures for `GoUsageLimitError` with `5 hour`, `weekly`, and `monthly`, `EntitlementError`, generic 429, generic 500, and malformed bodies produce the documented decisions

- [x] 2.6 Implement the usage client and restoration check
  - Owner: orchestrator
  - Depends: 2.3
  - Verify: mocked responses cover all-ok restoration, still-rate-limited, changed reset time, 401/403, timeout, and malformed JSON; no live API call runs in tests

- [x] 2.7 Implement warning delivery and deduplication
  - Owner: orchestrator
  - Depends: 2.3
  - Verify: the synthetic warning includes meter, reset time, free models, Beam training/30-day retention, and recovery commands; repeated activations in one window do not duplicate

- [x] 2.8 Implement `/model-fallback` commands
  - Owner: orchestrator
  - Depends: 2.3, 2.6
  - Verify: `status`, `auto`, `free`, `robust`, and an unknown argument each produce the documented state change and output

- [x] 2.9 Add startup version guard and blocked-state handling
  - Owner: orchestrator
  - Depends: 2.4, 2.5, 2.6
  - Verify: a version mismatch warns but loads; missing Beam, missing credential, and `EntitlementError` produce a blocked notice without routing to a paid model

- [x] 2.10 Write independent plugin verification tests
  - Owner: tester
  - Depends: 2.2 through 2.9
  - Verify: tester-authored tests run with `node --test` and fail when routing, classification, warning content, or restoration behavior is deliberately broken

## 3. Agents and Configuration

- [x] 3.1 Rewrite the orchestrator agent
  - Owner: orchestrator
  - Depends: 1.1
  - Verify: frontmatter uses `mode: primary`, `opencode-go/deepseek-v4.1-flash#max`, and V2 `permissions`; the body covers delegation, integration, verification, grilling gates, and worktree handoff

- [x] 3.2 Rewrite the researcher agent
  - Owner: orchestrator
  - Depends: 3.1
  - Verify: `mode: subagent`; edits allowed only under `docs/research/**` and `openspec/changes/*/research/**`; shell is limited to read-only commands; no subagent permission

- [x] 3.3 Rewrite the frontend agent
  - Owner: orchestrator
  - Depends: 3.1
  - Verify: `mode: subagent`; `opencode-go/hy4-flash#high`; edits denied outside `mobile/**` and `shared/**`; the prompt requires an explicit shared-file assignment; no subagent permission

- [x] 3.4 Rewrite the backend agent
  - Owner: orchestrator
  - Depends: 3.1
  - Verify: `mode: subagent`; `opencode-go/hy4-flash#high`; edits denied outside `backend/**` and `shared/**`; the prompt requires an explicit shared-file assignment; no subagent permission

- [x] 3.5 Rewrite the tester agent
  - Owner: orchestrator
  - Depends: 3.1
  - Verify: `mode: subagent`; `opencode-go/hy4-flash#high`; edits allowed only for test files and test configuration; no subagent permission

- [x] 3.6 Remove the legacy specialist files
  - Owner: orchestrator
  - Depends: 3.2 through 3.5
  - Verify: `mobile-dev.md`, `backend-dev.md`, and `test-engineer.md` are absent and no legacy ID appears in `opencode debug agents` when the worktree configuration is checked without the canonical checkout's inherited `.opencode` directory

- [x] 3.7 Migrate `.opencode/opencode.json` to V2
  - Owner: orchestrator
  - Depends: 3.1 through 3.6
  - Verify: no `agents` map, `instructions_file`, `permission`, or `tools` fields remain; `mcp.servers` contains `gitHub_personal` and `metro-mcp`; an isolated `opencode debug agents` check lists the five project agents

- [x] 3.8 Add shared permission guardrails
  - Owner: orchestrator
  - Depends: 3.7
  - Verify: config loads; `.env` reads still ask; `external_directory` rules cover home configuration paths; a denied shell command is rejected in the smoke test

## 4. Skills

- [x] 4.1 Install the twelve AI Hero skills project-locally
  - Owner: orchestrator
  - Depends: 1.1
  - Verify: `npx skills@1.10.1` runs with `--copy` and no global flag; all twelve IDs are present under `.opencode/skills`; `skills-lock.json` is at the repository root

- [x] 4.2 Replace the stale delegation skill
  - Owner: orchestrator
  - Depends: 4.1
  - Verify: `.opencode/skills/fitnessapp-agent-delegation` is removed; a new `agent-workflow` skill documents the four specialists, ownership, escalation, and no-nested-delegation rule

- [x] 4.3 Add the model-fallback skill
  - Owner: orchestrator
  - Depends: 4.1
  - Verify: the skill documents `status`, `auto`, `free`, and `robust`, the Beam privacy warning, manual override behavior, and restoration conditions

- [x] 4.4 Verify skill discovery and descriptions
  - Owner: tester
  - Depends: 4.1 through 4.3
  - Verify: every required `SKILL.md` exists with a non-empty description and no global path; model-invoked skills appear in the project catalog, while upstream user-invoked skills remain manually discoverable. Record the standalone `/api/skill` empty-catalog limitation if it remains reproducible

## 5. Repository Instructions and Tracking

- [x] 5.1 Rewrite `AGENTS.md`
  - Owner: orchestrator
  - Depends: 3.7, 4.2
  - Verify: the file describes the planning threshold, proposal grill, artifact approval, worktree confirmation, specialist ownership, verification, release grill, and archival; no Mistral, Windows-path, or V1 guidance remains

- [x] 5.2 Update `.gitignore`
  - Owner: orchestrator
  - Depends: 1.1
  - Verify: `openspec/changes/**/tasks.md` is no longer ignored; `.opencode/plugins/*/node_modules/` is ignored; `git check-ignore` confirms both

- [x] 5.3 Reconcile artifacts with the implementation
  - Owner: orchestrator
  - Depends: 2.1 through 5.2
  - Verify: any implementation divergence is reflected in `design.md` or `tasks.md`; `openspec validate "modernize-opencode-agent-workflow" --strict` passes

## 6. Verification

- [x] 6.1 Run mobile verification
  - Owner: tester
  - Depends: 3.3, 5.2
  - Verify: `cd mobile && npm test -- --runInBand` and `npm run lint` pass, or every failure matches the recorded baseline

- [x] 6.2 Run shared verification
  - Owner: tester
  - Depends: 3.5, 5.2
  - Verify: `cd shared && npm test` and `npx tsc --noEmit` pass, or every failure matches the recorded baseline

- [x] 6.3 Run backend verification
  - Owner: tester
  - Depends: 3.4, 5.2
  - Verify: `cd backend && mvn -q test` passes, or every failure matches the recorded baseline

- [x] 6.4 Run plugin verification
  - Owner: tester
  - Depends: 2.10
  - Verify: `cd .opencode/plugins/model-fallback && npm test && npm run typecheck` passes

- [x] 6.5 Check permission boundaries
  - Owner: tester
  - Depends: 3.2 through 3.8
  - Verify: tester cannot edit a production file; frontend cannot edit `backend/**`; researcher cannot edit code; a specialist cannot launch a subagent; each denial is recorded

- [x] 6.6 Run the fallback smoke test
  - Owner: tester
  - Depends: 2.7, 2.8, 2.9, 6.4
  - Verify: `/model-fallback free` activates Beam, the warning content is correct, `status` reports free mode, a restart preserves free mode, and `/model-fallback robust` restores the robust profile without issuing a paid request

- [x] 6.7 Run final artifact checks
  - Owner: orchestrator
  - Depends: 6.1 through 6.6
  - Verify: `openspec validate "modernize-opencode-agent-workflow" --strict` and `openspec status --change "modernize-opencode-agent-workflow"` report a valid, complete change

## 7. Release

- [x] 7.1 Run the two-axis code review
  - Owner: orchestrator
  - Depends: 6.7
  - Verify: standards and spec reviews are recorded with file and line references; every finding is fixed or explicitly accepted

- [x] 7.2 Run the release `grill-me` gate
  - Owner: orchestrator
  - Depends: 7.1
  - Verify: specification coverage, verification evidence, unresolved risks, and release readiness are reviewed; no task is unchecked and no required verification is missing

- [x] 7.3 Archive the change after explicit approval
  - Owner: orchestrator
  - Depends: 7.2 and separate user approval
  - Verify: the OpenSpec archive command succeeds, the capability specs are updated, and the change is no longer active
