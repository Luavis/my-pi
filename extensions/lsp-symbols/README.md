# lsp-symbols

Pi extension that lets the agent find methods, variables, functions, classes, and other symbols through local LSP servers.

It prefers Mason-installed binaries from:

- `~/.local/share/nvim/mason/bin`

and falls back to the normal `PATH`.

## Tool

- `lsp_find_symbols`

### Common uses

Document search in one file:

- `path`: `src/app.ts`
- `scope`: `document`
- `kinds`: `["method", "variable"]`

Workspace search in a project:

- `path`: `.`
- `scope`: `workspace`
- `query`: `useAuth`
- `language`: `typescript`

## Command

- `/lsp-servers` — show supported server mappings and whether the command is available

## Supported mappings

- TypeScript / JavaScript -> `vtsls`
- Go -> `gopls`
- Lua -> `lua-language-server`
- JSON -> `vscode-json-language-server`
- YAML -> `yaml-language-server`
- Markdown -> `marksman`
- TOML -> `taplo`
- Terraform / HCL -> `terraform-ls`

## Reload

After editing or adding the extension, run:

- `/reload`
