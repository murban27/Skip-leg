# agent-orchestration Specification

## Purpose
Defines how the orchestrator plans and delegates project work, how the four specialists divide responsibility, and which permissions enforce those boundaries.

## Requirements

### Requirement: Orchestrator owns delivery coordination

The `orchestrator` SHALL be the primary agent responsible for planning, delegation, integration, verification, and OpenSpec coordination. For OpenSpec changes it MUST delegate production and test implementation to specialists and MUST NOT author production code itself.

#### Scenario: Approved implementation is delegated

- **WHEN** an approved OpenSpec change contains frontend, backend, or test tasks
- **THEN** the orchestrator assigns each task to the owning specialist and limits itself to specification, coordination, integration, and verification work

#### Scenario: Trivial direct change

- **WHEN** a request is an isolated trivial fix that does not require OpenSpec
- **THEN** the orchestrator may implement it directly without creating a worktree

#### Scenario: Specialist unavailable

- **WHEN** a required specialist cannot be launched or fails before completing an assigned task
- **THEN** the orchestrator reports the blocked task and does not silently take over that specialist's production work

### Requirement: Specialist catalog

The project SHALL expose exactly `researcher`, `frontend`, `backend`, and `tester` as specialists, each operating in subagent mode.

#### Scenario: Specialist catalog is available

- **WHEN** the orchestrator lists available subagents
- **THEN** it finds the four named specialists and no other project implementation specialist

### Requirement: Specialist file ownership

Each specialist SHALL edit only its owned scope: `frontend` owns `mobile/**`, `backend` owns `backend/**`, and `tester` owns test files and test configuration. A file outside an agent's scope requires an explicit task assignment before editing.

#### Scenario: Frontend task

- **WHEN** an approved task changes React Native code under `mobile/`
- **THEN** the `frontend` agent is the only implementation owner for that task

#### Scenario: Tester edits production code

- **WHEN** the `tester` attempts to edit a production source file
- **THEN** OpenCode denies the edit and the tester returns a finding or test failure instead

#### Scenario: Shared file

- **WHEN** a change requires editing a shared contract or another cross-owner file
- **THEN** the orchestrator records one explicit owner and assigns that file to a single agent

### Requirement: Legacy specialist identities are removed

The legacy `mobile-dev`, `backend-dev`, and `test-engineer` agent IDs MUST NOT remain selectable after the migration.

#### Scenario: Legacy agent requested

- **WHEN** a user or prompt requests `mobile-dev`, `backend-dev`, or `test-engineer`
- **THEN** no such agent is available and the workflow maps the request to the corresponding new specialist

### Requirement: Researcher writes only research artifacts

The `researcher` SHALL be read-only except for cited research reports under `docs/research/**` and research files inside the active OpenSpec change directory.

#### Scenario: Research report

- **WHEN** the orchestrator requests an investigation with a documented report
- **THEN** the researcher may create or update the cited research file in an allowed research location

#### Scenario: Research code modification

- **WHEN** the researcher attempts to change application code, configuration, or tests
- **THEN** OpenCode denies the operation

### Requirement: Parallel work has disjoint ownership

The orchestrator MUST launch implementation agents in parallel only when their assigned tasks modify disjoint files and share no unresolved contract dependency. Changes affecting a shared contract MUST be sequenced before dependent parallel work.

#### Scenario: Parallel frontend and backend

- **WHEN** frontend and backend tasks implement an already approved contract without overlapping files
- **THEN** the orchestrator may run both specialists in parallel

#### Scenario: Unresolved shared contract

- **WHEN** frontend and backend tasks depend on a contract that is not yet settled
- **THEN** the orchestrator sequences the contract work first and does not run the dependent tasks concurrently

#### Scenario: Nested delegation

- **WHEN** a specialist considers launching another subagent
- **THEN** it returns the need to the orchestrator because only the orchestrator may delegate

### Requirement: Completion requires independent verification

The orchestrator MUST verify each completed task with its documented command or acceptance check before marking it complete. Every OpenSpec implementation MUST include independent tester verification in addition to any tests written by implementation agents.

#### Scenario: Task verification passes

- **WHEN** a specialist reports a task complete and its documented verification succeeds
- **THEN** the orchestrator records the task as complete with the verification result

#### Scenario: Verification fails

- **WHEN** a documented verification fails
- **THEN** the owning specialist receives the failure and the task remains incomplete

### Requirement: Agent assets are project-local

Agent definitions, skills, plugin code, plugin dependencies, and skill installation commands SHALL reside within the repository. Installation MUST use the local project through npm or npx and MUST NOT install these assets globally.

#### Scenario: Skill installation

- **WHEN** the selected AI Hero skills are installed or updated
- **THEN** they are written under the project's local skill source and no global skill directory is modified

#### Scenario: Plugin dependencies

- **WHEN** the fallback plugin dependencies are installed
- **THEN** they are isolated in the plugin package and recorded by its local npm lockfile

### Requirement: Selected workflow skills are available locally

The project SHALL provide local skills for grilling, research, codebase design, architecture improvement, TDD, bug diagnosis, code review, handoff, agent writing, retrospection, and model fallback.

#### Scenario: Specialist loads a relevant skill

- **WHEN** an agent starts work covered by a selected skill
- **THEN** the skill is discoverable from the project and loadable without network access
