import type { ExtensionAPI, ExtensionCommandContext } from "@mariozechner/pi-coding-agent";
import { Container, matchesKey, Text } from "@mariozechner/pi-tui";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, extname } from "node:path";

interface CostEntry {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

interface DailyCost {
  date: string;
  cost: number;
  calls: number;
}

interface ModelCost {
  model: string;
  cost: number;
  calls: number;
}

function getSessionDir(): string {
  const env = process.env.PI_CODING_AGENT_SESSION_DIR;
  if (env) return env;
  const home = process.env.HOME ?? process.env.USERPROFILE ?? "/root";
  return join(home, ".pi", "agent", "sessions");
}

function walkJsonlFiles(dir: string): string[] {
  const files: string[] = [];
  if (!existsSync(dir)) return files;
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...walkJsonlFiles(full));
      } else if (extname(entry.name) === ".jsonl") {
        files.push(full);
      }
    }
  } catch {
    // ignore
  }
  return files;
}

function parseSessions(sessionsDir: string): {
  dailyCosts: Map<string, { cost: number; calls: number }>;
  modelCosts: Map<string, { cost: number; calls: number }>;
  totalCost: number;
  totalCalls: number;
  firstDate: string | null;
  lastDate: string | null;
} {
  const dailyCosts = new Map<string, { cost: number; calls: number }>();
  const modelCosts = new Map<string, { cost: number; calls: number }>();
  let totalCost = 0;
  let totalCalls = 0;
  let firstDate: string | null = null;
  let lastDate: string | null = null;

  const files = walkJsonlFiles(sessionsDir);

  for (const file of files) {
    try {
      const content = readFileSync(file, "utf8");
      const lines = content.trim().split("\n");

      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const entry = JSON.parse(line);
          if (entry.type !== "message" || entry.message?.role !== "assistant") continue;

          const usage = entry.message.usage;
          if (!usage?.cost) continue;

          const cost = usage.cost;
          const msgCost =
            (cost.input ?? 0) +
            (cost.output ?? 0) +
            (cost.cacheRead ?? 0) +
            (cost.cacheWrite ?? 0);

          if (msgCost <= 0) continue;

          const date = (entry.timestamp as string)?.slice(0, 10);
          if (!date) continue;

          if (!firstDate || date < firstDate) firstDate = date;
          if (!lastDate || date > lastDate) lastDate = date;

          // Daily
          const daily = dailyCosts.get(date) ?? { cost: 0, calls: 0 };
          daily.cost += msgCost;
          daily.calls += 1;
          dailyCosts.set(date, daily);

          // Model
          const model = entry.message.model ?? "unknown";
          const mc = modelCosts.get(model) ?? { cost: 0, calls: 0 };
          mc.cost += msgCost;
          mc.calls += 1;
          modelCosts.set(model, mc);

          totalCost += msgCost;
          totalCalls += 1;
        } catch {
          // skip malformed lines
        }
      }
    } catch {
      // skip unreadable files
    }
  }

  return { dailyCosts, modelCosts, totalCost, totalCalls, firstDate, lastDate };
}

function getLast7Days(): string[] {
  const days: string[] = [];
  const now = new Date();
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}

function formatCost(n: number): string {
  if (n >= 1000) return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (n >= 1) return `$${n.toFixed(2)}`;
  return `$${n.toFixed(4)}`;
}

const DAY_NAMES = ["일", "월", "화", "수", "목", "금", "토"];

function getDayName(dateStr: string): string {
  const d = new Date(dateStr + "T00:00:00Z");
  return DAY_NAMES[d.getUTCDay()];
}

function showCostUi(
  data: ReturnType<typeof parseSessions>,
  args: string,
  ctx: ExtensionCommandContext,
) {
  const { dailyCosts, modelCosts, totalCost, totalCalls, firstDate, lastDate } = data;

  if (!ctx.hasUI) {
    console.log(`Total cost: ${formatCost(totalCost)} (${totalCalls} calls)`);
    return;
  }

  const last7 = getLast7Days();
  const thisWeekTotal = last7.slice(-3).reduce((sum, d) => sum + (dailyCosts.get(d)?.cost ?? 0), 0);
  const lastWeekTotal = last7.slice(0, 4).reduce((sum, d) => sum + (dailyCosts.get(d)?.cost ?? 0), 0);

  return ctx.ui.custom((_tui, theme, _kb, done) => {
    const lines: string[] = [];
    const w = 56;

    // Header
    lines.push(theme.fg("accent", theme.bold("💰 Pi Usage & Cost")));
    lines.push("");

    // Period
    const period = firstDate && lastDate ? `${firstDate} ~ ${lastDate}` : "No data";
    lines.push(theme.fg("muted", `  Period: ${period}`));
    lines.push("");

    // Today
    const today = new Date().toISOString().slice(0, 10);
    const todayCost = dailyCosts.get(today)?.cost ?? 0;
    const todayCalls = dailyCosts.get(today)?.calls ?? 0;
    lines.push(theme.fg("accent", theme.bold("  Today")));
    lines.push(`    ${formatCost(todayCost)}  (${todayCalls} calls)`);
    lines.push("");

    // Last 7 days
    lines.push(theme.fg("accent", theme.bold("  Last 7 Days")));
    for (const d of last7) {
      const dc = dailyCosts.get(d);
      const cost = dc?.cost ?? 0;
      const calls = dc?.calls ?? 0;
      const isToday = d === today;
      const dayName = getDayName(d);
      const marker = isToday ? theme.fg("accent", " ◀") : "";
      const costStr = formatCost(cost);

      // Bar (max 16 chars)
      const maxBarCost = Math.max(...last7.map((dd) => dailyCosts.get(dd)?.cost ?? 0), 0.01);
      const barLen = maxBarCost > 0 ? Math.round((cost / maxBarCost) * 16) : 0;
      const bar = cost > 0 ? theme.fg("accent", "█".repeat(barLen)) + theme.fg("dim", "░".repeat(16 - barLen)) : theme.fg("dim", "░".repeat(16));

      lines.push(
        `    ${d.slice(5)} (${dayName}) ${bar} ${costStr}${marker}`
      );
      if (calls > 0) {
        lines.push(theme.fg("dim", `                    ${calls} calls`));
      }
    }
    lines.push("");

    // Weekly summary
    lines.push(theme.fg("accent", theme.bold("  Weekly")));
    lines.push(`    This week (last 3 days):  ${formatCost(thisWeekTotal)}`);
    lines.push(`    Last 4 days:              ${formatCost(lastWeekTotal)}`);
    lines.push("");

    // Model breakdown
    if (modelCosts.size > 0) {
      lines.push(theme.fg("accent", theme.bold("  By Model")));
      const sortedModels = [...modelCosts.entries()].sort((a, b) => b[1].cost - a[1].cost);
      for (const [model, mc] of sortedModels) {
        const pct = totalCost > 0 ? ((mc.cost / totalCost) * 100).toFixed(1) : "0.0";
        lines.push(`    ${formatCost(mc.cost)}  ${pct}%  ${model}  (${mc.calls} calls)`);
      }
      lines.push("");
    }

    // Total
    lines.push(theme.fg("accent", theme.bold("  Total")));
    lines.push(`    ${formatCost(totalCost)}  (${totalCalls} calls)`);
    lines.push("");
    lines.push(theme.fg("dim", "  Press Enter or Esc to close"));

    const container = new Container();
    container.addChild(new Text(lines.join("\n"), 1, 0));

    return {
      render: (width: number) => container.render(width),
      invalidate: () => container.invalidate(),
      handleInput: (data: string) => {
        if (matchesKey(data, "enter") || matchesKey(data, "escape")) {
          done(undefined);
        }
      },
    };
  });
}

export default function (pi: ExtensionAPI) {
  pi.registerCommand("cost", {
    description: "Show usage cost statistics (daily, weekly, by model)",
    handler: async (_args, ctx) => {
      const sessionsDir = getSessionDir();
      const data = parseSessions(sessionsDir);

      if (data.totalCalls === 0) {
        if (ctx.hasUI) {
          ctx.ui.notify("No usage data found", "warning");
        }
        return;
      }

      await showCostUi(data, _args, ctx);
    },
  });
}
