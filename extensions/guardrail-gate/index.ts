import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { createLsToolDefinition } from "@mariozechner/pi-coding-agent";
import { existsSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { requestBinaryApproval } from "../shared/decision-ui";

const HOME = os.homedir();
const ZSH_SECRETS = path.resolve(HOME, ".config/zsh/.secrets");
const BLOCK_REASON =
  "Blocked by guardrail-gate: protected paths include .env, .envrc, any .ssh directory, and ~/.config/zsh/.secrets.";
const APPROVAL_UNAVAILABLE_REASON =
  "Blocked by guardrail-gate: sudo and install commands require explicit user approval, but interactive approval is unavailable.";
const APPROVE_OPTION = "Approve and run";
const DENY_OPTION = "Deny";

function normalizePath(value: string) {
  return path.resolve(value);
}

function pathParts(value: string) {
  return normalizePath(value).split(path.sep).filter(Boolean);
}

function isProtectedPath(value: string) {
  const absolute = normalizePath(value);
  const base = path.basename(absolute);

  if (base === ".env" || base === ".envrc") return true;
  if (absolute === ZSH_SECRETS) return true;
  if (pathParts(absolute).includes(".ssh")) return true;

  return false;
}

function blockIfProtected(value: string) {
  if (isProtectedPath(value)) {
    throw new Error(BLOCK_REASON);
  }
}

function notifyBlocked(ctx: { hasUI: boolean; ui: { notify?: (message: string, type?: "info" | "warning" | "error") => void } }, detail: string) {
  if (ctx.hasUI) ctx.ui.notify?.(`guardrail-gate blocked access: ${detail}`, "warning");
}

function notifyApprovalRequired(ctx: { hasUI: boolean; ui: { notify?: (message: string, type?: "info" | "warning" | "error") => void } }, detail: string) {
  if (ctx.hasUI) ctx.ui.notify?.(`guardrail-gate requires approval: ${detail}`, "warning");
}

function resolveFromCwd(cwd: string, input?: string) {
  return path.resolve(cwd, input || ".");
}


function createGuardedLsTool(cwd: string) {
  return createLsToolDefinition(cwd, {
    operations: {
      exists: (absolutePath) => (isProtectedPath(absolutePath) ? false : existsSync(absolutePath)),
      stat: (absolutePath) => {
        blockIfProtected(absolutePath);
        return statSync(absolutePath);
      },
      readdir: (absolutePath) => {
        blockIfProtected(absolutePath);
        return readdirSync(absolutePath).filter((entry) => !isProtectedPath(path.join(absolutePath, entry)));
      },
    },
  });
}


function stripSafeExcludeOperands(command: string) {
  // Allow fd/rg exclude patterns for protected names. These are guardrail-preserving
  // because they reduce traversal scope rather than access the protected paths.
  // Apply globally so wrapped/multiline commands are handled too.
  return command
    .replace(/(\s-E\s+)(["']?)(?:\.envrc|\.env|\.ssh)\2(?=\s|$)/g, "$1")
    .replace(/(\s--exclude\s+)(["']?)(?:\.envrc|\.env|\.ssh)\2(?=\s|$)/g, "$1")
    .replace(/(\s--exclude=)(["']?)(?:\.envrc|\.env|\.ssh)\2(?=\s|$)/g, "$1")
    .replace(/(\s-g\s+)(["'])!\*\*\/(?:\.envrc|\.env)\2(?=\s|$)/g, "$1")
    .replace(/(\s-g\s+)(["'])!\*\*\/\.ssh\/\*\*\2(?=\s|$)/g, "$1")
    .replace(/(\s--glob\s+)(["'])!\*\*\/(?:\.envrc|\.env)\2(?=\s|$)/g, "$1")
    .replace(/(\s--glob\s+)(["'])!\*\*\/\.ssh\/\*\*\2(?=\s|$)/g, "$1");
}

function bashTouchesProtectedPath(command: string) {
  const commandToCheck = stripSafeExcludeOperands(command);
  return (
    /(^|[\s'"`])(~\/\.ssh|\.\/\.ssh|\.ssh\/|\/\.ssh(\/|$))/.test(commandToCheck) ||
    /(^|[\s'"`])(~\/\.config\/zsh\/\.secrets|\.config\/zsh\/\.secrets)(?=$|[\s'"`])/.test(commandToCheck) ||
    /(^|[\s'"`./])\.envrc(?=$|[\s'"`/])/.test(commandToCheck) ||
    /(^|[\s'"`./])\.env(?=$|[\s'"`/])/.test(commandToCheck)
  );
}

function bashRequiresApproval(command: string) {
  const prefix = String.raw`(^|[;&|()\n])\s*(?:(?:command)\s+|env\s+(?:\S+=\S+\s+)*|arch\s+\S+\s+)*`;
  const installPatterns: Array<[RegExp, string]> = [
    [new RegExp(`${prefix}(?:sudo)\\b`), "sudo command"],
    [new RegExp(`${prefix}(?:/opt/homebrew/bin/|/usr/local/bin/)?brew\\s+(?:install|reinstall|bundle)\\b`), "Homebrew install"],
    [new RegExp(`${prefix}go\\s+(?:install|get)\\b`), "Go install"],
    [new RegExp(`${prefix}(?:npm|pnpm|yarn|bun)\\s+(?:install|i|add|ci)\\b`), "Node package install"],
    [new RegExp(`${prefix}(?:pip|pip3|pipx)\\s+install\\b`), "Python package install"],
    [new RegExp(`${prefix}(?:python|python3)\\s+-m\\s+pip\\s+install\\b`), "Python package install"],
    [new RegExp(`${prefix}uv\\s+(?:add|sync|pip\\s+install|tool\\s+install)\\b`), "uv install"],
    [new RegExp(`${prefix}cargo\\s+install\\b`), "Cargo install"],
    [new RegExp(`${prefix}gem\\s+install\\b`), "Ruby gem install"],
    [new RegExp(`${prefix}composer\\s+(?:install|require)\\b`), "Composer package install"],
    [new RegExp(`${prefix}(?:apt|apt-get|dnf|yum|apk)\\s+(?:install|add)\\b`), "system package install"],
    [new RegExp(`${prefix}pacman\\s+-S\\b`), "system package install"],
    [new RegExp(`${prefix}make\\s+install\\b`), "make install"],
  ];

  return installPatterns.find(([pattern]) => pattern.test(command))?.[1];
}

async function requestCommandApproval(
  ctx: { hasUI: boolean; ui: { notify?: (message: string, type?: "info" | "warning" | "error") => void; select?: (prompt: string, options: string[], opts?: unknown) => Promise<string | undefined> } },
  command: string,
  reason: string,
) {
  notifyApprovalRequired(ctx, `${reason}: ${command}`);

  if (!ctx.hasUI) {
    return { approved: false, reason: APPROVAL_UNAVAILABLE_REASON };
  }

  const approved = await requestBinaryApproval(ctx, {
    title: "guardrail-gate",
    reason,
    body: `Command:\n${command}`,
    approveLabel: APPROVE_OPTION,
    denyLabel: DENY_OPTION,
  });

  if (approved) return { approved: true };
  return { approved: false, reason: "Blocked by guardrail-gate: user denied approval for sudo/install command." };
}

export default function (pi: ExtensionAPI) {
  pi.on("before_agent_start", async (event) => ({
    systemPrompt:
      event.systemPrompt +
      "\n\nGuardrail gate: never read, grep, find, ls, write, edit, or access via bash any .env file, any .envrc file, any .ssh directory, or ~/.config/zsh/.secrets. Any sudo command or software/dependency installation command requires explicit user approval before running, including brew install/reinstall/bundle, go install, npm/pnpm/yarn install/add, pip install, uv add/sync/pip install/tool install, cargo install, gem install, system package installs, and make install. Prefer bash with rg and fd instead of the grep and find tools.",
  }));

  pi.on("user_bash", async (event, ctx) => {
    if (bashTouchesProtectedPath(event.command)) {
      notifyBlocked(ctx, event.command);
      return {
        result: {
          output: `${BLOCK_REASON}\n`,
          exitCode: 1,
          cancelled: false,
          truncated: false,
        },
      };
    }

    const approvalReason = bashRequiresApproval(event.command);
    if (approvalReason) {
      const approval = await requestCommandApproval(ctx, event.command, approvalReason);
      if (!approval.approved) {
        return {
          result: {
            output: `${approval.reason}\n`,
            exitCode: 1,
            cancelled: false,
            truncated: false,
          },
        };
      }
    }

    return undefined;
  });

  pi.on("tool_call", async (event, ctx) => {
    if (["read", "write", "edit", "ls"].includes(event.toolName)) {
      const rawPath = typeof event.input?.path === "string" ? event.input.path : ".";
      const absolutePath = resolveFromCwd(ctx.cwd, rawPath);
      if (isProtectedPath(absolutePath)) {
        notifyBlocked(ctx, rawPath);
        return { block: true, reason: BLOCK_REASON };
      }
    }

    if (event.toolName === "grep" || event.toolName === "find") {
      return {
        block: true,
        reason: "Blocked by guardrail-gate: use bash with rg/fd instead of the grep/find tools.",
      };
    }

    if (event.toolName === "bash") {
      const command = String(event.input?.command || "");
      if (bashTouchesProtectedPath(command)) {
        notifyBlocked(ctx, command);
        return { block: true, reason: BLOCK_REASON };
      }

      const approvalReason = bashRequiresApproval(command);
      if (approvalReason) {
        const approval = await requestCommandApproval(ctx, command, approvalReason);
        if (!approval.approved) return { block: true, reason: approval.reason };
      }
    }

    return undefined;
  });

  pi.registerTool(createGuardedLsTool(process.cwd()));

  pi.registerCommand("guardrail-status", {
    description: "Show active protected paths for guardrail-gate",
    handler: async (_args, ctx) => {
      ctx.ui.notify(
        "guardrail-gate active: blocks .env, .envrc, any .ssh directory, and ~/.config/zsh/.secrets; requires approval for sudo and install commands",
        "info",
      );
    },
  });
}
