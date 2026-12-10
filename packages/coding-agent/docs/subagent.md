# Subagents

The built-in `task` tool delegates one self-contained job to a subagent: a child agent with its own context window that reports back to the parent.

```
Use task to inspect the authentication code and report every place a token is refreshed.
```

The parent model sees only the child's final report, not its intermediate tool calls. The child does not see the parent conversation, so the `task` text must contain the goal, relevant paths, constraints, and what the report must include.

## Agent definitions

An agent is a markdown file with YAML frontmatter and a system prompt body:

```markdown
---
name: scout
description: Fast codebase reconnaissance
tools: read, grep, find, ls, bash
model: anthropic/claude-haiku-5-5
---

Inspect the repository and return compressed, factual notes. Do not modify files.
```

| Field | Required | Meaning |
|---|---|---|
| `name` | yes | Name passed to the `task` tool's `agent` parameter |
| `description` | yes | One-line description shown in agent lists |
| `tools` | no | Comma-separated list or YAML list of parent tools the child may call. Omit to allow every callable tool except `task` |
| `model` | no | `provider/id`, or a bare id when unambiguous. Omit to inherit the parent model |

The body becomes an extra system-prompt section for the child. The tool also rebuilds the rest of the system prompt for the child's tool set, so the child is not told about tools it cannot call.

Agents are loaded from:

- `~/.pi/agent/agents/*.md`
- the nearest `.pi/agents/*.md`, only when the session trusts the project

Project agents override user agents with the same name.

## Execution model

- The child runs in the same process as a plain agent loop and uses the parent's model, authentication, and provider runtime.
- Its tool calls go through the parent session's tool pipeline, including `tool_call` and `tool_result` hooks, permission checks, and nested-call events.
- The child cannot call `task`, so subagents do not recurse. `task` cannot be listed in an agent's `tools`.
- At most four subagents run at once per session; further calls wait for a slot.
- The child's token usage is added to the parent session's totals through the tool result.
- The final report is truncated to 50 KB or 2,000 lines. The child transcript is not saved to the session file; the parent records a bounded `nestedCalls` summary of the child's tool calls, plus the report and small status details.
- Aborting the parent turn aborts a running child.

## Disable the tool

Remove the built-in extension in settings:

```json
{ "extensions": ["-builtin:subagent"] }
```

`pi --no-extensions` disables it along with every other extension. SDK sessions that add `createSubagentExtension()` can omit it instead.

`--tools -task` does not remove it: extension tools are registered active and are not part of the built-in `defaultTools` list.
