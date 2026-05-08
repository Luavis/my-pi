/**
 * Background Process Manager Extension
 *
 * Manages named background processes that persist for the session.
 * Processes are auto-killed on session shutdown.
 *
 * Tools:
 *   bg           Run a command as a named background process (start/stop/restart/list/status/logs)
 *   bg_run       Quick-start a one-shot command in the background with a label
 *
 * Commands:
 *   /bg          Open interactive process manager (list, stop, restart)
 *   /bg-stop     Stop all background processes
 */
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { spawn, ChildProcess } from "node:child_process";
import type { AutocompleteItem } from "@mariozechner/pi-tui";

interface BgProcess {
	name: string;
	command: string;
	cwd: string;
	pid?: number;
	startedAt: number;
	proc: ChildProcess;
	logs: string[];
	stopped: boolean;
}

const processes = new Map<string, BgProcess>();
const MAX_LOG_LINES = 500;

function startProcess(
	name: string,
	command: string,
	cwd: string,
): BgProcess {
	const existing = processes.get(name);
	if (existing && !existing.stopped) {
		existing.proc.kill("SIGTERM");
	}

	const proc = spawn("bash", ["-c", command], {
		cwd,
		stdio: ["ignore", "pipe", "pipe"],
		env: { ...process.env },
	});

	const logs: string[] = [];

	proc.stdout?.on("data", (data: Buffer) => {
		for (const line of data.toString().split("\n")) {
			const trimmed = line.trim();
			if (trimmed) {
				logs.push(trimmed);
				if (logs.length > MAX_LOG_LINES) logs.shift();
			}
		}
	});

	proc.stderr?.on("data", (data: Buffer) => {
		for (const line of data.toString().split("\n")) {
			const trimmed = line.trim();
			if (trimmed) {
				logs.push(trimmed);
				if (logs.length > MAX_LOG_LINES) logs.shift();
			}
		}
	});

	const bg: BgProcess = {
		name,
		command,
		cwd,
		pid: proc.pid,
		startedAt: Date.now(),
		proc,
		logs,
		stopped: false,
	};

	proc.on("exit", (_code, _signal) => {
		bg.stopped = true;
	});

	processes.set(name, bg);
	return bg;
}

function stopProcess(name: string): boolean {
	const bg = processes.get(name);
	if (!bg || bg.stopped) return false;
	bg.proc.kill("SIGTERM");
	bg.stopped = true;
	return true;
}

function stopAll() {
	for (const [name] of processes) {
		stopProcess(name);
	}
}

function formatUptime(ms: number): string {
	const sec = Math.floor(ms / 1000);
	if (sec < 60) return `${sec}s`;
	const min = Math.floor(sec / 60);
	if (min < 60) return `${min}m ${sec % 60}s`;
	const hr = Math.floor(min / 60);
	return `${hr}h ${min % 60}m`;
}

function listProcesses(): string {
	const entries = Array.from(processes.entries());
	if (entries.length === 0) return "No background processes running.";

	const lines = entries.map(([name, bg]) => {
		const status = bg.stopped ? "🔴 stopped" : "🟢 running";
		const uptime = formatUptime(Date.now() - bg.startedAt);
		const pid = bg.pid ?? "?";
		return `  ${name}: ${status}  PID=${pid}  uptime=${uptime}\n    cmd: ${bg.command}\n    cwd: ${bg.cwd}`;
	});

	return `Background processes (${entries.length}):\n${lines.join("\n")}`;
}

export default function (pi: ExtensionAPI) {
	pi.on("session_shutdown", async () => {
		stopAll();
	});

	// ── Tool: bg ──────────────────────────────────────────────

	pi.registerTool({
		name: "bg",
		label: "Background Process",
		description:
			"Manage named background processes. Actions: start, stop, restart, list, status, logs. Use this to run long-lived servers or commands in the background for debugging.",
		parameters: Type.Object({
			action: Type.String({
				description: 'One of: "start", "stop", "restart", "list", "status", "logs"',
			}),
			name: Type.Optional(
				Type.String({
					description: "Process name (required for start/stop/restart/status/logs)",
				}),
			),
			command: Type.Optional(
				Type.String({
					description: "Shell command to run (required for start/restart)",
				}),
			),
			cwd: Type.Optional(
				Type.String({
					description: "Working directory (default: current project dir)",
				}),
			),
			lines: Type.Optional(
				Type.Integer({
					description: "Number of log lines to show (default 30, for logs action)",
				}),
			),
		}),
		async execute(_toolCallId, params, _signal, onUpdate, ctx) {
			const { action, name, command, lines } = params;
			const cwd = params.cwd || ctx.cwd;

			switch (action) {
				case "start": {
					if (!name || !command) {
						return {
							content: [{ type: "text", text: "Error: 'name' and 'command' are required for start." }],
							details: {},
						};
					}
					onUpdate?.({ content: [{ type: "text", text: `Starting background process "${name}"...` }] });
					const bg = startProcess(name, command, cwd);
					// Small delay so we can detect immediate crashes
					await new Promise((r) => setTimeout(r, 800));
					if (bg.stopped) {
						const lastLogs = bg.logs.slice(-10).join("\n");
						return {
							content: [{ type: "text", text: `❌ "${name}" exited immediately. Logs:\n${lastLogs || "(no output)"}` }],
							details: {},
						};
					}
					return {
						content: [{ type: "text", text: `✅ "${name}" started (PID ${bg.pid}) — cwd: ${cwd}` }],
						details: {},
					};
				}

				case "stop": {
					if (!name) return { content: [{ type: "text", text: "Error: 'name' is required." }], details: {} };
					const stopped = stopProcess(name);
					if (!stopped && !processes.has(name)) {
						return { content: [{ type: "text", text: `No process named "${name}".` }], details: {} };
					}
					return { content: [{ type: "text", text: `🛑 "${name}" stopped.` }], details: {} };
				}

				case "restart": {
					if (!name) return { content: [{ type: "text", text: "Error: 'name' is required." }], details: {} };
					const existing = processes.get(name);
					if (!existing) {
						if (!command) return { content: [{ type: "text", text: `No process named "${name}" and no command given.` }], details: {} };
					}
					const cmd = command || existing?.command || "";
					if (!cmd) return { content: [{ type: "text", text: "Error: no command to restart with." }], details: {} };
					onUpdate?.({ content: [{ type: "text", text: `Restarting "${name}"...` }] });
					if (existing && !existing.stopped) existing.proc.kill("SIGTERM");
					await new Promise((r) => setTimeout(r, 400));
					const bg = startProcess(name, cmd, existing?.cwd || cwd);
					await new Promise((r) => setTimeout(r, 800));
					if (bg.stopped) {
						const lastLogs = bg.logs.slice(-10).join("\n");
						return {
							content: [{ type: "text", text: `❌ "${name}" exited on restart. Logs:\n${lastLogs || "(no output)"}` }],
							details: {},
						};
					}
					return {
						content: [{ type: "text", text: `✅ "${name}" restarted (PID ${bg.pid})` }],
						details: {},
					};
				}

				case "list": {
					return { content: [{ type: "text", text: listProcesses() }], details: {} };
				}

				case "status": {
					if (!name) return { content: [{ type: "text", text: listProcesses() }], details: {} };
					const bg = processes.get(name);
					if (!bg) return { content: [{ type: "text", text: `No process named "${name}".` }], details: {} };
					const status = bg.stopped ? "🔴 stopped" : "🟢 running";
					const uptime = formatUptime(Date.now() - bg.startedAt);
					return {
						content: [{
							type: "text",
							text: `${name}: ${status}  PID=${bg.pid ?? "?"}  uptime=${uptime}\ncmd: ${bg.command}\ncwd: ${bg.cwd}`,
						}],
						details: {},
					};
				}

				case "logs": {
					if (!name) return { content: [{ type: "text", text: "Error: 'name' is required." }], details: {} };
					const bg = processes.get(name);
					if (!bg) return { content: [{ type: "text", text: `No process named "${name}".` }], details: {} };
					const n = lines ?? 30;
					const tail = bg.logs.slice(-n);
					const prefix = bg.logs.length > n ? `... (${bg.logs.length - n} earlier lines omitted)\n` : "";
					const suffix = bg.stopped ? "\n(process has exited)" : `\n(${bg.logs.length} lines captured, showing last ${n})`;
					return {
						content: [{ type: "text", text: `${prefix}${tail.join("\n")}${suffix}` }],
						details: {},
					};
				}

				default:
					return { content: [{ type: "text", text: `Unknown action: "${action}". Use start|stop|restart|list|status|logs.` }], details: {} };
			}
		},
	});

	// ── Tool: bg_run (convenience one-liner) ───────────────────

	pi.registerTool({
		name: "bg_run",
		label: "Run in Background",
		description:
			"Quickly start a named command in the background. Shorthand for bg with action=start.",
		parameters: Type.Object({
			name: Type.String({
				description: "Process name",
			}),
			command: Type.String({
				description: "Shell command to run",
			}),
			cwd: Type.Optional(
				Type.String({
					description: "Working directory (default: project dir)",
				}),
			),
		}),
		async execute(_toolCallId, params, _signal, onUpdate, ctx) {
			const cwd = params.cwd || ctx.cwd;
			onUpdate?.({ content: [{ type: "text", text: `Starting "${params.name}"...` }] });
			const bg = startProcess(params.name, params.command, cwd);
			await new Promise((r) => setTimeout(r, 800));
			if (bg.stopped) {
				const lastLogs = bg.logs.slice(-10).join("\n");
				return {
					content: [{ type: "text", text: `❌ "${params.name}" exited immediately. Logs:\n${lastLogs || "(no output)"}` }],
					details: {},
				};
			}
			return {
				content: [{ type: "text", text: `✅ "${params.name}" running (PID ${bg.pid})` }],
				details: {},
			};
		},
	});

	// ── Commands ───────────────────────────────────────────────

	pi.registerCommand("bg", {
		description: "List background processes (or /bg-stop to kill all)",
		getArgumentCompletions: (_prefix: string): AutocompleteItem[] | null => {
			return Array.from(processes.keys()).map((name) => ({ value: name, label: name }));
		},
		handler: async (args, ctx) => {
			if (args.trim()) {
				const bg = processes.get(args.trim());
				if (!bg) {
					ctx.ui.notify(`No process "${args.trim()}"`, "error");
					return;
				}
				const status = bg.stopped ? "🔴 stopped" : "🟢 running";
				ctx.ui.notify(`${bg.name}: ${status}  PID=${bg.pid ?? "?"}  uptime=${formatUptime(Date.now() - bg.startedAt)}`, "info");
				return;
			}
			const entries = Array.from(processes.entries());
			if (entries.length === 0) {
				ctx.ui.notify("No background processes", "info");
				return;
			}
			for (const [name, bg] of entries) {
				const status = bg.stopped ? "🔴" : "🟢";
				ctx.ui.notify(`${status} ${name} (PID ${bg.pid ?? "?"}) ${bg.command}`, "info");
			}
		},
	});

	pi.registerCommand("bg-stop", {
		description: "Stop all background processes",
		handler: async (_args, ctx) => {
			const count = Array.from(processes.values()).filter((bg) => !bg.stopped).length;
			if (count === 0) {
				ctx.ui.notify("No running processes", "info");
				return;
			}
			stopAll();
			ctx.ui.notify(`Stopped ${count} process(es)`, "info");
		},
	});

	// ── Status widget ──────────────────────────────────────────

	pi.on("session_start", async (_event, ctx) => {
		updateWidget(ctx);
	});

	function updateWidget(ctx: { ui: { setWidget: (id: string, lines: string[]) => void } }) {
		const running = Array.from(processes.values()).filter((bg) => !bg.stopped);
		if (running.length === 0) {
			ctx.ui.setWidget("bg", []);
			return;
		}
		const lines = running.map((bg) => `🟢 ${bg.name} (${bg.pid})`);
		ctx.ui.setWidget("bg", [`bg: ${lines.join(", ")}`]);
	}
}
