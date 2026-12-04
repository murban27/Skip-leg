# Proposal

## Why

The agent layer still targets Mistral, deprecated OpenCode V1 fields, and stale Windows paths, so it no longer matches the project's OpenCode V2 and OpenCode Go setup. It also lacks enforced file ownership, predictable handling of shared Go limits, and a reliable handoff from approved specifications into an isolated worktree.

## What Changes

- Replace the orchestrator and three specialist roles with two primary-capable agents and four specialists: `orchestrator`, `researcher`, `frontend`, `backend`, and `tester`. **BREAKING**: rename `mobile-dev` to `frontend`, `backend-dev` to `backend`, and `test-engineer` to `tester`.
- Rewrite all agent prompts for OpenCode V2 and assign project-local permissions: the orchestrator coordinates and integrates, the researcher is read-only outside research artifacts, implementation agents own their stack directories, and the tester owns tests and verification.
- Configure a robust default model profile, a manual-selection override, and a free-model fallback profile. All paid OpenCode Go models share one allowance, so account-limit failures will not cascade across paid models.
- Add a project-local TypeScript OpenCode plugin, distributed with its own npm package, to apply model profiles, switch all roles to the free fallback after a confirmed shared-limit failure, warn about privacy and reset timing, and restore the robust profile after a reset.
- Add a project-local `model-fallback` skill for manual recovery and profile control, and replace the stale delegation skill with policy matching the new workflow.
- Install the selected AI Hero skills locally through `npx skills` for interview, research, architecture, TDD, diagnosis, review, handoff, agent writing, and retrospection. No global skill or agent installation.
- Require grilling before approval of large OpenSpec proposals and again after implementation, tests, and code review but before archival.
- After specification approval and just-in-time confirmation, create one git worktree, move the approved OpenSpec change directory and session into it, and keep commits, pushes, and publication as separately approved actions.
- Migrate `.opencode/opencode.json` to V2 configuration while preserving the existing personal GitHub MCP rename, and track OpenSpec `tasks.md` files so the complete change can travel with the worktree.
- Update `AGENTS.md` and remove obsolete Mistral, Windows-path, and V1 configuration guidance.

## Capabilities

### New Capabilities

- `agent-orchestration`: Defines the orchestrator, specialist roles, delegation boundaries, file ownership, and escalation rules.
- `model-resilience`: Defines model profiles, manual overrides, shared-limit behavior, free fallback, warnings, and restoration.
- `spec-driven-delivery`: Defines when OpenSpec and grilling are required, how proposal and release gates work, and how approved work moves into a worktree.

### Modified Capabilities

None.

## Impact

- Agent configuration: `.opencode/opencode.json` and `.opencode/agents/*`.
- New local plugin package: `.opencode/plugins/model-fallback/*`.
- Project skills: `.opencode/skills/*`, including AI Hero-managed skills and the fallback/delegation workflow.
- Repository instructions and workflow: `AGENTS.md`, `.gitignore`, and OpenSpec change tracking.
- No application runtime, API, database, mobile, shared-module, or deployment behavior changes.
- New local npm dependencies for the plugin package and skill CLI usage; no global installation.
