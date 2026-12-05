---
name: agent-workflow
description: Delegate FitnessApp work to the four project specialists with disjoint file ownership, explicit shared-file assignments, independent verification, and escalation to the orchestrator. Use when planning, assigning, integrating, or verifying specialist work.
---

# Agent workflow

The orchestrator coordinates delivery. Exactly four project specialists exist: `researcher`, `frontend`, `backend`, and `tester`.

## Ownership

| Specialist | Owned work |
| --- | --- |
| `researcher` | Read-only analysis and cited reports under `docs/research/**` or the active change's `research/` directory |
| `frontend` | `mobile/**` implementation |
| `backend` | `backend/**` implementation |
| `tester` | Test files, approved test configuration, and independent verification |

The orchestrator owns `.opencode/**`, `openspec/**`, `AGENTS.md`, integration, and release coordination. During an OpenSpec implementation, production and test implementation belong to specialists; the orchestrator integrates and verifies their work.

## Assign a task

Give each specialist a self-contained delegation containing:

1. The OpenSpec task ID and the decision or acceptance criterion it implements.
2. Every file or directory it may change.
3. Relevant specification excerpts or pointers.
4. The exact verification command and the recorded baseline, when failures already exist.

Assign each `shared/**` file to exactly one of `frontend` or `backend` for that task. Name the file in the delegation; scope permission alone is not an assignment. The tester never receives production implementation ownership.

## Sequence the work

Run specialists in parallel only when their file sets are disjoint and the contract between them is already settled. Sequence a shared contract or cross-owner change before dependent work. A specialist returns any newly discovered dependency to the orchestrator instead of editing outside its assignment.

Only the orchestrator delegates. A specialist that needs more delegation reports that need to the orchestrator; it does not launch a child agent.

## Escalate

If a required specialist cannot be launched or stops before completing its assignment, mark that task blocked and report the failure. Keep its production or test ownership intact while the user decides how to proceed. Route requests using the current IDs; the retired IDs `mobile-dev`, `backend-dev`, and `test-engineer` are not available.

## Integrate and verify

For every reported completion:

1. Inspect the changed files against the assignment and specification.
2. Run the task's documented verification, or compare its failure with the recorded baseline.
3. Obtain independent tester verification for every OpenSpec implementation.
4. Record evidence in the active change's `verification.md` before marking the task complete.

Return failures to the owning specialist with the exact error and unchanged ownership.
