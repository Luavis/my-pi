# AGENTS.md

This file stores persistent preferences, tastes, and working habits for the user.

## Purpose
- Use this file as long-term memory for user preferences.
- When the user says things like **"remember this"**, **"record this"**, or asks for **self-learning**, append the relevant note here.
- Prefer concise, actionable notes that help future work.

## How to Update
- Add new preferences under the most relevant section.
- Keep entries specific and practical.
- If a preference changes, update the old note instead of duplicating it.
- Preserve important stable preferences; remove outdated ones when clearly replaced.
- Timestamp major updates when useful.

## Sections

### Communication Preferences
- _No preferences recorded yet._

### Coding Preferences
- _No preferences recorded yet._

### Product / Design Taste
- _No preferences recorded yet._

### Tooling / Workflow Preferences
- Prefer `fd` instead of `find`, and `rg` instead of `grep`.
- Personal homelab-related GitHub repositories should go under the `spice-laboratory` organization. Ask the user when ownership is tricky or ambiguous.
- A designated GitHub Actions self-hosted runner exists for internal homelab access: org `spice-laboratory`, runner `github-runner-107`, labels `self-hosted`, `Linux`, `X64`, `proxmox`, `lxc`, `deploy`. GitHub Actions using this runner can access internal systems such as Proxmox/Kubernetes when credentials are provided as repo secrets.
- GitHub Actions can access `luavis.dev` when the workflow is configured with appropriate credentials/secrets; prefer Actions-based deployment for repos that target `luavis.dev` when the user requests automated deployment.

### Things to Avoid
- Never deploy anything unless the user explicitly says to deploy it.

### Saved Notes
- 2026-05-02: In `eunyul-youtube`, `--time=start,end` means the placeholder window, not the live-stream window. Example: `--time=10,20` => placeholder from 10:00 to 20:00, live stream outside that range.
- 2026-05-02: For `eunyul-youtube` deployment, build with `GOOS=linux GOARCH=amd64`, deploy to the remote host via `ssh go2rtc` under `/root/eunyul-youtube`, and run with `nohup ./eunyul-youtube --time=... > nohup.out 2>&1 &`.

## Self-Learning Rule
When the user explicitly asks to remember or record something, write it into this file so it can be reused in future tasks.
