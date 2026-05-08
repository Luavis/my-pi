/**
 * Powerlevel10k-style prompt for pi agent
 *
 * Left-only border:
 *   ╭─ 󰁨 󰚩 model  󰮜 thinking   ~/path   branch  󰄑 12.3%/200k
 *   │   content line
 *   ╰─❯ cursor line
 *
 * Toggle with /p10k command. Uses Nerd Font icons.
 */

import { CustomEditor, type ExtensionAPI, type Theme } from "@mariozechner/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@mariozechner/pi-tui";
import { execSync } from "node:child_process";
import { homedir } from "node:os";

// ─── Nerd Font Icons ────────────────────────────────────────────────────────
const I = {
  pi: "\ue22c", //  
  model: "\udb81\udea9", // 󰚩
  thinking: "\uee9c", // 
  context: "\uef11", // 
  flex: "\uf06d", // 
  folder: "\uf07b", //  
  folderOpen: "\uf07c", // 
  gitBranch: "\uf126", //  
  arrow: "\u276f", // ❯

  cornerTL: "\u256d", // ╭
  cornerBL: "\u2570", // ╰
  horiz: "\u2500", // ─
  pipe: "\u2502", // │
  separator: "\ue0b1", // 
} as const;

// ─── Border color: #ffffff ───────────────────────────────────────────────────
const B_FG = "\x1b[38;2;108;108;108m";
const B_RST = "\x1b[39m";
function b(s: string): string {
  return B_FG + s + B_RST;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function shortenPath(cwd: string): string {
  const home = homedir();
  if (cwd === home) return "~";
  if (cwd.startsWith(home + "/")) return "~" + cwd.slice(home.length);
  return cwd;
}

function getGitBranch(cwd: string): string | null {
  try {
    return (
      execSync("git rev-parse --abbrev-ref HEAD 2>/dev/null", {
        cwd,
        timeout: 2000,
        encoding: "utf-8",
      }).trim() || null
    );
  } catch {
    return null;
  }
}

function formatCtxWindow(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`;
  return `${tokens}`;
}

function isFlexMode(): boolean {
  return Boolean((globalThis as any).__PI_FLEX_MODE);
}

/** Visible width for plain strings (no ANSI). Supplementary-plane glyphs counted as 2. */
function gw(s: string): number {
  let w = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    w += cp >= 0x10000 ? 2 : cp >= 0x20 ? 1 : 0;
  }
  return w;
}

// ─── P10k Editor ─────────────────────────────────────────────────────────────

const PREFIX_MID = "│   "; // 4 visible chars
const PREFIX_END = "╰─❯ "; // 4 visible chars
const PREFIX_W = 4;

class P10kEditor extends CustomEditor {
  private appTheme: Theme;
  private cwd: string;
  private modelId: string;
  private getThinkingLevel: () => string;
  private gitBranch: string | null;
  private getContextUsageStr: () => string;

  constructor(
    tui: any,
    editorTheme: any,
    keybindings: any,
    appTheme: Theme,
    cwd: string,
    modelId: string,
    getThinkingLevel: () => string,
    gitBranch: string | null,
    getContextUsageStr: () => string,
  ) {
    super(tui, editorTheme, keybindings);
    this.appTheme = appTheme;
    this.cwd = cwd;
    this.modelId = modelId;
    this.getThinkingLevel = getThinkingLevel;
    this.gitBranch = gitBranch;
    this.getContextUsageStr = getContextUsageStr;
    // Our prefix provides indentation — no need for extra editor padding
    this.setPaddingX(0);
  }

  updateInfo(
    cwd: string,
    modelId: string,
    gitBranch: string | null,
  ) {
    this.cwd = cwd;
    this.modelId = modelId;
    this.gitBranch = gitBranch;
  }

  dispose() {
    // nothing to clean up (no timers)
  }

  override render(width: number): string[] {
    const innerW = width - PREFIX_W;
    if (innerW < 10) return super.render(width);

    // Render editor narrower so we have room for our left border prefix
    const lines = super.render(innerW);
    if (lines.length === 0) return lines;

    // ── Build the result ──
    const result: string[] = [];

    // Line 0: our info line (full width, no right border)
    result.push(this.buildInfoLine(width));

    // Separate content lines from editor's borders.
    // Editor renders: [topBorder, ...contentLines, bottomBorder]
    // We discard both borders and add our own left prefix.
    const contentLines = lines.slice(1, -1); // strip editor top & bottom border

    if (contentLines.length === 0) {
      // Edge case: editor had only borders, no content lines.
      // Show an empty prompt line.
      result.push(b(PREFIX_END));
    } else {
      for (let i = 0; i < contentLines.length; i++) {
        const isLast = i === contentLines.length - 1;
        const prefix = isLast ? b(PREFIX_END) : b(PREFIX_MID);
        result.push(prefix + contentLines[i]);
      }
    }

    return result;
  }

  /**
   * ╭─ 󰁨 󰚩 model  󰮜 thinking   path   branch  󰄑 37.0%/200k
   */
  private buildInfoLine(width: number): string {
    const t = this.appTheme;
    const segs: Array<{ text: string; color: string }> = [];

    // Pi icon
    segs.push({ text: ` ${I.pi} `, color: "accent" });

    // Model
    const shortModel = this.modelId.split("/").pop() ?? this.modelId;
    segs.push({ text: ` ${I.model} ${shortModel} `, color: "accent" });

    // Thinking (read fresh on every render so changes are always reflected)
    const thinkingLevel = this.getThinkingLevel();
    if (thinkingLevel && thinkingLevel !== "off") {
      segs.push({
        text: ` ${I.thinking} ${thinkingLevel} `,
        color: this.thinkingColor(thinkingLevel),
      });
    }

    // Flex mode (shown only when enabled)
    if (isFlexMode()) {
      segs.push({ text: ` ${I.flex} flex `, color: "warning" });
    }

    // Directory
    const shortPath = shortenPath(this.cwd);
    const dirIcon = shortPath === "~" ? I.folder : I.folderOpen;
    segs.push({ text: ` ${dirIcon} ${shortPath} `, color: "success" });

    // Git branch
    if (this.gitBranch) {
      segs.push({ text: ` ${I.gitBranch} ${this.gitBranch} `, color: "warning" });
    }

    // Context usage
    segs.push({
      text: ` ${I.context} ${this.getContextUsageStr()} `,
      color: "muted",
    });

    // Build: ╭─ <segments with  between>
    let line = b(I.cornerTL + I.horiz);
    for (let i = 0; i < segs.length; i++) {
      line += t.fg(segs[i]!.color, segs[i]!.text);
      if (i < segs.length - 1) {
        line += t.fg("dim", I.separator);
      }
    }

    return truncateToWidth(line, width, "");
  }

  private thinkingColor(level: string): string {
    const map: Record<string, string> = {
      minimal: "thinkingMinimal",
      low: "thinkingLow",
      medium: "thinkingMedium",
      high: "thinkingHigh",
      xhigh: "thinkingXhigh",
    };
    return map[level] ?? "muted";
  }
}

// ─── Extension ───────────────────────────────────────────────────────────────

export default function (pi: ExtensionAPI) {
  let enabled = false;
  let currentEditor: P10kEditor | null = null;

  function makeContextGetter(ctx: any): () => string {
    return () => {
      try {
        const usage = ctx.getContextUsage();
        const tokens = usage?.tokens ?? 0;
        const window = ctx.model?.contextWindow ?? 200000;
        const pct = window > 0 ? ((tokens / window) * 100).toFixed(1) : "0.0";
        return `${pct}%/${formatCtxWindow(window)}`;
      } catch {
        return "0.0%/200k";
      }
    };
  }

  function install(ctx: any) {
    if (!ctx.hasUI) return;

    // Remove default pi footer
    ctx.ui.setFooter(() => ({
      invalidate() { },
      render(): string[] {
        return [];
      },
    }));

    const ctxGetter = makeContextGetter(ctx);

    ctx.ui.setEditorComponent((tui: any, editorTheme: any, keybindings: any) => {
      if (currentEditor) currentEditor.dispose();

      const editor = new P10kEditor(
        tui,
        editorTheme,
        keybindings,
        ctx.ui.theme,
        ctx.cwd,
        ctx.model?.id ?? "no-model",
        () => pi.getThinkingLevel() ?? "off",
        getGitBranch(ctx.cwd),
        ctxGetter,
      );
      currentEditor = editor;
      return editor;
    });

    enabled = true;
  }

  function uninstall(ctx: any) {
    if (currentEditor) {
      currentEditor.dispose();
      currentEditor = null;
    }
    if (ctx?.hasUI) {
      ctx.ui.setEditorComponent(undefined);
      ctx.ui.setFooter(undefined);
    }
    enabled = false;
  }

  pi.on("session_start", async (_event, ctx) => {
    install(ctx);
  });

  pi.on("session_shutdown", async () => {
    if (currentEditor) {
      currentEditor.dispose();
      currentEditor = null;
    }
  });

  pi.on("model_select", async (_event, ctx) => {
    if (currentEditor) {
      currentEditor.updateInfo(
        ctx.cwd,
        ctx.model?.id ?? "no-model",
        getGitBranch(ctx.cwd),
      );
    }
  });

  pi.registerCommand("p10k", {
    description: "Toggle powerlevel10k-style prompt",
    handler: async (_args, ctx) => {
      if (enabled) {
        uninstall(ctx);
        ctx.ui.notify("Powerlevel10k disabled", "info");
      } else {
        install(ctx);
        ctx.ui.notify("Powerlevel10k enabled", "info");
      }
    },
  });
}
