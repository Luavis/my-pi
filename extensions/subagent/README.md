# Forked Subagent Extension

This extension adds a `subagent` tool to pi.

## What it does

- forks the current session with `pi --fork`
- runs the child agent in a separate `pi` subprocess
- lets the child inherit the current conversation/project context
- keeps the child isolated from the parent session
- supports single, parallel, and chained delegation
- lets the parent agent override the child model when the user explicitly asks for a specific model

## Installed files

- `~/.pi/agent/extensions/subagent-fork/index.ts`
- `~/.pi/agent/extensions/subagent-fork/agents.ts`
- `~/.pi/agent/agents/scout.md`
- `~/.pi/agent/agents/planner.md`
- `~/.pi/agent/agents/reviewer.md`
- `~/.pi/agent/agents/worker.md`

## Model override examples

Single run:

```json
{ "agent": "reviewer", "task": "Review the recent change", "model": "anthropic/claude-opus-4-5" }
```

Parallel run with one override:

```json
{ "tasks": [{ "agent": "scout", "task": "Research options", "model": "openai/gpt-5.1" }, { "agent": "reviewer", "task": "Review defaults" }] }
```

## Notes

- the parent session must be persisted; ephemeral `--no-session` runs cannot be forked
- project-local agents from `.pi/agents` are supported via `agentScope: "project" | "both"`
- each agent can define a default model in frontmatter with `model: provider/model-id`
- tool calls can pass `model` at the top level for single mode, or on each `tasks[]` / `chain[]` item; when omitted, the agent's default model is used
- the default `worker` agent does not expose `subagent`, which avoids accidental recursion

## Reload

Run `/reload` in pi to load the extension.
