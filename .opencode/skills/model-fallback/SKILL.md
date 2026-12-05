---
name: model-fallback
description: Inspect or change FitnessApp's shared OpenCode Go model profile, interpret fallback warnings, preserve manual model selections, and handle exhausted allowances or blocked recovery. Use when model routing, Go usage limits, Beam Contributor, or /model-fallback is involved.
---

# Model fallback

The local `.opencode/plugins/model-fallback` plugin manages routing without rewriting agent or OpenCode configuration. `/model-fallback` commands execute directly in the plugin and do not require a model turn.

## Commands

| Command | Effect |
| --- | --- |
| `/model-fallback status` | Show the active profile and source, exhausted meter and reset, role models, manual sessions, and current usage when available |
| `/model-fallback free` | Force the free profile for all non-manual sessions; automatic restoration and paid alternatives stay disabled until another profile action |
| `/model-fallback robust` | Force the robust profile, clear fallback meter state and the fallback warning marker, even if the shared allowance is still exhausted; automatic fallback stays disabled until another profile action |
| `/model-fallback auto` | Clear the current session's manual selection, clear one-shot alternatives, and return profile control to automatic routing; other sessions keep their manual selections |

An unknown action returns the valid actions and current status. With no argument, the command shows status.

## Profiles

Robust routing:

| Role | Model |
| --- | --- |
| `orchestrator` | `opencode-go/deepseek-v4.1-flash#max` |
| `frontend`, `backend`, `tester`, `researcher` | `opencode-go/hy4-flash#high` |

The orchestrator's paid model-specific alternative is `opencode-go/kimi-k3.1-pro#max`. A model-specific alternative is tried at most once and never as a response to a shared usage-limit failure.

Free routing after a confirmed shared 5-hour, weekly, or monthly limit:

| Role | Model |
| --- | --- |
| `orchestrator` | `opencode-go/beam-contributor#max` |
| Every specialist | `opencode-go/beam-contributor#high` |

**Privacy:** Beam Contributor permits training on request data and retains it for 30 days. Every fallback activation warning must disclose this together with the exhausted meter, reset time when known, active models, and recovery commands.

## Manual selections

A user's manual model selection is authoritative for that session. Automatic routing, fallback, and restoration leave it unchanged. A manual orchestrator selection does not change specialist routing; specialists still follow the shared profile. Use `/model-fallback auto` only when that session should rejoin automatic routing.

## Recovery and blocked states

Automatic free mode restores robust routing only after the Go usage endpoint confirms that all relevant meters are no longer rate-limited, then notifies the user. An unreadable endpoint leaves free mode active and reports pending restoration. Free mode forced with `/model-fallback free` is not automatically restored.

If Beam Contributor is unavailable, route the affected request to Beam, report the blocked state, and never fall through to the paid robust model. If the workspace is not entitled to a selected model, report blocked and stop. Wait for user direction rather than silently choosing another paid or contributor model. A user-forced profile is authoritative: automatic fallback, paid alternatives, and restoration stay off until the user chooses another profile action. Profile state persists in plugin storage across restarts; agent and OpenCode configuration files retain the robust defaults.
