# AGENTS.md — FitnessApp Monorepo

## Project purpose

FitnessApp helps trainers and clients track workouts, fitness activities, and progress. Trainers manage clients, assign training plans, and track progress metrics. The mobile client uses React Native 0.88 with TypeScript; the backend uses Java, Spring Boot, and Maven; shared TypeScript contracts live in `shared/`.

## Architecture and navigation

- Keep business domain logic separate from platform UI, transport, and persistence implementations.
- Use CodeGraph for symbol navigation and reference tracing when the repository has a `.codegraph/` index. Otherwise use the built-in read, grep, and glob tools and verify every referenced symbol against its source.
- Keep changes within the approved task. Preserve existing package structure, public contracts, and module conventions.
- Respect the existing Maven and Gradle proxy configuration. Use repository wrappers when present.

## Planning threshold

Use OpenSpec for work that touches multiple files or packages, changes a schema or API, changes architecture, or changes the agent workflow. An isolated trivial fix may be implemented directly without a worktree.

The lifecycle is `/opsx:propose` → `/opsx:apply` → `/opsx:archive`, with the approval gates below.

### Proposal gate

1. Map affected symbols and modules, define scope boundaries, and specify contracts before implementation.
2. Before a proposal grill, inspect the orchestrator's active model profile. If the free profile or a manually downgraded model is active, disclose that grilling quality is reduced and obtain explicit approval to continue or wait for the robust model. Record the choice.
3. Run the project-local `grill-me` skill on the proposal, design, and specifications. Research facts instead of asking the user for information the repository or primary documentation can establish. Resolve every blocking finding.
4. Present the complete artifacts and wait for explicit user approval. Do not implement or create a worktree before that approval.

### Worktree handoff

After artifact approval, ask for just-in-time confirmation of the worktree action. Then create `.worktrees/<change>` on branch `openspec/<change>`, move the approved change directory and session into it, and compare SHA-256 manifests before and after the move. Keep exactly one active change directory. Report that the canonical checkout shows the moved files as uncommitted deletions.

Do not begin implementation until the session's working directory is the worktree. Record the handoff evidence in the change's `verification.md`.

### Implementation

1. Follow `tasks.md` in dependency order and implement only the approved specifications.
2. Re-check affected symbols before editing and confirm imports and cross-module calls afterward.
3. Mark a task complete only after its documented verification passes or every failure matches the recorded baseline.
4. Keep commits, pushes, publication, and archival as separate actions, each requiring its own explicit approval.

## Specialist ownership

The primary `orchestrator` plans, delegates, integrates, and verifies. Exactly four specialists exist:

| Specialist | Ownership |
| --- | --- |
| `researcher` | Read-only analysis and cited research artifacts |
| `frontend` | `mobile/**` implementation |
| `backend` | `backend/**` implementation |
| `tester` | Test files, approved test configuration, and independent verification |

The orchestrator owns `.opencode/**`, `openspec/**`, `AGENTS.md`, and integration. During OpenSpec implementation, production and test implementation belong to specialists.

Use the `agent-workflow` skill when assigning work. Every delegation states the task ID, owned paths, acceptance criteria, and verification command. Assign each `shared/**` file to exactly one implementation agent per task. Parallel tasks require disjoint files and settled contracts. Only the orchestrator delegates; specialists escalate new dependencies instead of launching subagents or editing outside their assignment. If a required specialist is unavailable, report the blocked task rather than silently taking over its work.

## Verification

Record baseline results before edits and evidence in `openspec/changes/<change>/verification.md`. Use the narrowest command that proves each task:

- Mobile: `cd mobile && npm test -- --runInBand --watchAll=false`, then `npm run lint`.
- Shared: `cd shared && npm test -- --runInBand --watchAll=false`, then `npx tsc --noEmit`.
- Backend: `cd backend && mvn -q test`.
- Model plugin: `cd .opencode/plugins/model-fallback && npm test && npm run typecheck`.

Every OpenSpec implementation requires independent tester verification. Preserve pre-existing failures as baseline; report them separately from new failures.

## Release gate

After implementation and verification:

1. Run the two-axis `code-review` skill for repository standards and specification coverage. Fix or explicitly accept every finding with file and line references.
2. Before the release grill, apply the same reasoning-profile disclosure: a free or manually downgraded orchestrator model requires explicit approval before the gate can complete.
3. Run the release `grill-me` gate on specification coverage, verification evidence, unresolved risks, and release readiness. No task may remain unchecked and no required verification may be missing.
4. Archive only after the release gate and separate explicit user approval. Commits, pushes, and publication still require their own approvals.

## Project-local OpenCode assets

Keep agent definitions, skills, plugin code, dependencies, and installation state inside the repository. Never modify global OpenCode configuration, global skills, or globally installed npm packages for this project.

Canonical agents live in `.opencode/agents/`; canonical skills live in `.opencode/skills/`; shared V2 configuration lives in `.opencode/opencode.json`. Use the `model-fallback` skill for model routing, manual selections, shared Go limits, Beam Contributor privacy, and restoration. Manual model selection is authoritative and transient profiles never rewrite configuration files.

The twelve AI Hero skills are pinned by root `skills-lock.json`. To update them, rerun the pinned `skills@1.10.1` installer with the same twelve `-s` selections and `-a opencode -y --copy`, then move the resulting `.agents/skills/<id>` directories to `.opencode/skills/<id>` and remove `.agents`. Do not pass `--global` and do not leave duplicate skill copies.
