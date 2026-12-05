# spec-driven-delivery Specification

## Purpose
Defines when OpenSpec and grilling are mandatory, how proposal and release gates are completed, and how approved work moves into an isolated worktree.

## Requirements

### Requirement: Changes have an explicit planning threshold

A change MUST use OpenSpec and both grilling gates when it affects multiple modules, a public API or schema, architecture, security, dependencies, or the agent workflow. A trivial isolated fix or documentation-only edit MAY proceed without OpenSpec unless the user requests it. When classification is uncertain, the change MUST be treated as requiring OpenSpec.

#### Scenario: Multi-module feature

- **WHEN** a request changes mobile and backend behavior together
- **THEN** the orchestrator creates an OpenSpec change before implementation

#### Scenario: Trivial isolated fix

- **WHEN** a request corrects one isolated defect or documentation sentence without changing architecture, APIs, schemas, dependencies, or workflow
- **THEN** the orchestrator may implement it directly

#### Scenario: Uncertain scope

- **WHEN** the available information does not clearly place a change below the threshold
- **THEN** the orchestrator uses the OpenSpec workflow

### Requirement: Proposal gate uses grilling before approval

Large changes MUST run the project-local `grill-me` workflow before their OpenSpec artifacts are finalized. Questions SHALL be asked in dependency-aware rounds, facts SHALL be researched by the agent rather than asked of the user, and unresolved branches MUST be settled before the artifacts are presented for approval.

#### Scenario: Proposal grilling starts

- **WHEN** a large change enters the proposal phase
- **THEN** the orchestrator runs `grill-me` and organizes questions into rounds whose prerequisites are already resolved

#### Scenario: Unresolved decision

- **WHEN** a material decision remains unresolved
- **THEN** the artifacts are not presented as ready and no worktree is created

#### Scenario: Decisions are recorded

- **WHEN** the grilling session concludes
- **THEN** the accepted decisions are reflected in the proposal, specifications, design, and tasks

### Requirement: Grilling gates use the reasoning profile

Proposal and release grilling MUST run with the orchestrator's active reasoning model. If only a free fallback model or a manually downgraded model is available, the system MUST disclose the downgrade and obtain explicit user approval before treating the grilling gate as complete.

#### Scenario: Robust reasoning model available

- **WHEN** a grilling gate starts on the robust orchestrator model
- **THEN** the gate proceeds normally

#### Scenario: Model downgraded

- **WHEN** shared limits or manual selection place the orchestrator on a non-robust model
- **THEN** the orchestrator warns that grilling quality is reduced and asks whether to continue or wait for the robust model

### Requirement: Approved specifications precede worktree creation

No implementation or worktree creation SHALL begin until the user approves the complete proposal, specifications, design, and tasks. Immediately before creating a worktree, the orchestrator MUST request just-in-time confirmation for that repository action.

#### Scenario: Artifacts presented

- **WHEN** all required planning artifacts exist and validate
- **THEN** the orchestrator presents them and waits for explicit approval

#### Scenario: Approval before confirmation

- **WHEN** the user approves the artifacts but has not confirmed worktree creation
- **THEN** the orchestrator requests worktree confirmation and does not create it yet

### Requirement: One approved change moves into one worktree

After approval and just-in-time confirmation, the orchestrator SHALL create one worktree for the active change, move the complete approved OpenSpec change directory from the canonical checkout into the corresponding path in the worktree, and move the current session into that worktree. It MUST NOT copy the change directory or leave a duplicate active change behind.

#### Scenario: Successful handoff

- **WHEN** the user confirms worktree creation
- **THEN** the worktree contains the single approved change directory and subsequent work occurs there

#### Scenario: Session moved

- **WHEN** the change directory has been moved successfully
- **THEN** the orchestrator session moves to the worktree and verifies its working directory

#### Scenario: Worktree creation fails

- **WHEN** worktree creation fails before the change directory is moved
- **THEN** the approved artifacts and session remain in the canonical checkout and the failure is reported

#### Scenario: Move fails

- **WHEN** the change directory cannot be moved after worktree creation
- **THEN** the orchestrator restores the canonical location, reports the incomplete handoff, and does not begin implementation

### Requirement: Repository mutations remain separately authorized

Moving into a worktree SHALL NOT authorize commits, pushes, pull requests, deployment, publication, or archival. Each of those actions requires separate user confirmation.

#### Scenario: Implementation completes

- **WHEN** implementation and verification finish in the worktree
- **THEN** the orchestrator reports changes without committing or pushing unless separately authorized

### Requirement: Release gate precedes archival

After implementation, verification, and two-axis code review, the orchestrator MUST run the release `grill-me` gate before OpenSpec archival. The gate SHALL review specification coverage, verification evidence, unresolved risks, and release readiness. Archival SHALL occur only after the gate and explicit user approval.

#### Scenario: Release readiness review

- **WHEN** implementation, tests, and code review are complete
- **THEN** the orchestrator runs the release grilling gate against the approved specifications and recorded verification results

#### Scenario: Missing verification

- **WHEN** a required task or verification is incomplete
- **THEN** the release gate cannot pass and archival is blocked

#### Scenario: Archival approved

- **WHEN** the release gate and user approval are complete
- **THEN** the orchestrator may archive the change through the OpenSpec workflow

### Requirement: Task plans are executable and owned

The tasks artifact SHALL assign every implementation task to one specialist, declare dependencies, and include a completion or verification check. OpenSpec task state MUST remain versioned with the change rather than being excluded by repository ignore rules.

#### Scenario: Task plan is approved

- **WHEN** the tasks artifact is presented for approval
- **THEN** every task has one owner, explicit dependencies where needed, and a verifiable completion condition

#### Scenario: Task state moves with the change

- **WHEN** the change directory moves into the worktree
- **THEN** its `tasks.md` is present and can be tracked by git
