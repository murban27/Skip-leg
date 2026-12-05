# model-resilience Specification

## Purpose
Defines the robust model profile, user-controlled overrides, account-limit detection, and the safe transition to and from a free fallback profile.

## Requirements

### Requirement: Robust orchestrator profile

The automatic profile SHALL route the `orchestrator` to `opencode-go/deepseek-v4.1-flash#max` (the Go provider's DeepSeek V4.1 Flash 1017 model) and SHALL use `opencode-go/kimi-k3.1-pro#max` as its paid model-specific alternative.

#### Scenario: Orchestrator starts normally

- **WHEN** no manual or fallback override is active
- **THEN** the orchestrator uses `opencode-go/deepseek-v4.1-flash#max`

#### Scenario: Orchestrator primary is model-specifically unavailable

- **WHEN** the orchestrator model fails for a reason that does not indicate an exhausted shared Go allowance
- **THEN** the plugin may retry with `opencode-go/kimi-k3.1-pro#max` and reports the substitution

### Requirement: Robust specialist profile

The automatic profile SHALL route specialists as follows:

- `frontend`: `opencode-go/hy4-flash#high`
- `backend`: `opencode-go/hy4-flash#high`
- `tester`: `opencode-go/hy4-flash#high`
- `researcher`: `opencode-go/hy4-flash#high`

#### Scenario: New specialist session

- **WHEN** the orchestrator launches a specialist while the robust profile is active
- **THEN** the specialist starts with its configured robust model and variant

#### Scenario: Profile models share the Go provider

- **WHEN** the robust, free, or alternative profile resolves a managed role
- **THEN** every selected model belongs to the `opencode-go` provider

### Requirement: Paid alternatives are limited to model-specific failures

The plugin MUST NOT treat one paid Go model's failure as evidence that another paid model has a separate allowance. It MAY use at most one documented paid alternative for a role when the error is model-specific, but MUST stop paid fallback when the error indicates that the shared 5-hour, weekly, or monthly allowance is exhausted.

#### Scenario: Model-specific failure

- **WHEN** a selected Go model is unavailable for a reason unrelated to a shared usage meter
- **THEN** the plugin may switch that role to its documented alternative and warns the user

#### Scenario: Shared five-hour limit

- **WHEN** a request fails because the shared five-hour meter is exhausted
- **THEN** the plugin does not try another paid Go model and activates the free fallback profile

#### Scenario: Shared weekly or monthly limit

- **WHEN** a request fails because the shared weekly or monthly allowance is exhausted
- **THEN** the plugin does not try another paid Go model and activates the free fallback profile

### Requirement: Manual model selection is authoritative

A model selected manually by the user SHALL remain authoritative for that session until the user changes it or explicitly restores automatic routing. Automatic model resolution, fallback, and restoration MUST NOT overwrite that session's manual selection.

#### Scenario: User selects a free model manually

- **WHEN** the user manually selects a model for the current session
- **THEN** automation leaves that session on the selected model

#### Scenario: Manual selection affects specialists

- **WHEN** a manual selection is active only for the orchestrator session
- **THEN** the system warns that specialist sessions continue to follow the active shared profile and offers a project-wide profile action

#### Scenario: Explicit automatic routing

- **WHEN** the user explicitly restores automatic routing
- **THEN** the session may use the active shared profile again

### Requirement: Free fallback maps every role to Beam Contributor

After a confirmed shared-allowance failure, the free profile SHALL route the orchestrator to `opencode-go/beam-contributor#max` and every specialist to `opencode-go/beam-contributor#high`. If Beam Contributor is unavailable, the plugin MUST keep the robust profile inactive for affected requests, report the blocked state, and MUST NOT silently choose another contributor model.

#### Scenario: Shared limit activates free mode

- **WHEN** the plugin confirms any shared Go usage meter is exhausted
- **THEN** all profile-routed roles switch to Beam Contributor with the orchestrator at `#max` and specialists at `#high`

#### Scenario: Free model unavailable

- **WHEN** Beam Contributor cannot serve a request
- **THEN** the plugin reports that automatic recovery is blocked and waits for user direction

### Requirement: Fallback warning discloses limits and privacy

Activating the free profile SHALL immediately notify the user with the exhausted meter, its reset time when known, the active fallback models, and the fact that Beam Contributor permits training on request data with 30-day retention. The switch MUST NOT be silent.

#### Scenario: Visible fallback warning

- **WHEN** the fallback profile activates
- **THEN** the user receives a warning identifying the limit, reset time, active free model, and privacy implications

### Requirement: Robust profile restores only after confirmed reset

The plugin SHALL restore the robust profile after the usage endpoint confirms that the relevant Go meters are no longer rate-limited, unless a session has an authoritative manual selection. Restoration MUST notify the user.

#### Scenario: Reset confirmed

- **WHEN** the usage meters report `ok` after their documented reset
- **THEN** the plugin restores robust model routing for non-manual sessions and future specialists, then notifies the user

#### Scenario: Reset cannot be verified

- **WHEN** the plugin cannot confirm that the shared limit has reset
- **THEN** it keeps the free profile active and warns that automatic restoration is pending

#### Scenario: Manual override during fallback

- **WHEN** the user manually changes a session's model while free fallback is active
- **THEN** restoration leaves that session's manual model unchanged

### Requirement: Profile state survives restarts

The active shared profile MUST be persisted in project plugin storage and applied to future orchestrator requests and newly created subagents after an OpenCode restart. The plugin MUST NOT implement profile changes by rewriting agent or OpenCode configuration files.

#### Scenario: Restart during fallback

- **WHEN** OpenCode restarts while the free profile is active and no reset is confirmed
- **THEN** new profile-routed work continues on Beam Contributor and repeats the fallback warning

#### Scenario: Inspect configuration after switching

- **WHEN** any profile is activated or restored
- **THEN** the project agent and OpenCode configuration files retain the robust defaults rather than the transient profile state
