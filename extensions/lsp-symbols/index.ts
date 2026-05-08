import { StringEnum, Type } from "@mariozechner/pi-ai";
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";

const MASON_BIN_DIR = join(process.env.HOME ?? "", ".local/share/nvim/mason/bin");
const LSP_TIMEOUT_MS = 20000;
const MAX_STDERR_LINES = 100;

const SYMBOL_KIND_NAMES: Record<number, string> = {
	1: "file",
	2: "module",
	3: "namespace",
	4: "package",
	5: "class",
	6: "method",
	7: "property",
	8: "field",
	9: "constructor",
	10: "enum",
	11: "interface",
	12: "function",
	13: "variable",
	14: "constant",
	15: "string",
	16: "number",
	17: "boolean",
	18: "array",
	19: "object",
	20: "key",
	21: "null",
	22: "enumMember",
	23: "struct",
	24: "event",
	25: "operator",
	26: "typeParameter",
};

const SYMBOL_KIND_IDS = Object.fromEntries(
	Object.entries(SYMBOL_KIND_NAMES).map(([id, name]) => [name.toLowerCase(), Number(id)]),
) as Record<string, number>;

const SERVER_CONFIGS = [
	{
		id: "vtsls",
		label: "VTSLS",
		command: "vtsls",
		args: ["--stdio"],
		languages: ["typescript", "javascript", "typescriptreact", "javascriptreact"],
		extensions: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"],
		rootMarkers: ["tsconfig.json", "jsconfig.json", "package.json", "deno.json", "deno.jsonc"],
	},
	{
		id: "gopls",
		label: "gopls",
		command: "gopls",
		args: [],
		languages: ["go"],
		extensions: [".go"],
		rootMarkers: ["go.work", "go.mod"],
	},
	{
		id: "lua-language-server",
		label: "LuaLS",
		command: "lua-language-server",
		args: [],
		languages: ["lua"],
		extensions: [".lua"],
		rootMarkers: [".luarc.json", ".luarc.jsonc", "stylua.toml", ".git"],
	},
	{
		id: "vscode-json-language-server",
		label: "JSON Language Server",
		command: "vscode-json-language-server",
		args: ["--stdio"],
		languages: ["json", "jsonc"],
		extensions: [".json", ".jsonc"],
		rootMarkers: ["package.json", ".git"],
	},
	{
		id: "yaml-language-server",
		label: "YAML Language Server",
		command: "yaml-language-server",
		args: ["--stdio"],
		languages: ["yaml"],
		extensions: [".yaml", ".yml"],
		rootMarkers: [".git"],
	},
	{
		id: "marksman",
		label: "Marksman",
		command: "marksman",
		args: ["server"],
		languages: ["markdown"],
		extensions: [".md", ".markdown", ".mdx"],
		rootMarkers: [".git"],
	},
	{
		id: "taplo",
		label: "Taplo",
		command: "taplo",
		args: ["lsp", "stdio"],
		languages: ["toml"],
		extensions: [".toml"],
		rootMarkers: ["taplo.toml", "pyproject.toml", "Cargo.toml", ".git"],
	},
	{
		id: "terraform-ls",
		label: "Terraform LS",
		command: "terraform-ls",
		args: ["serve"],
		languages: ["terraform"],
		extensions: [".tf", ".tfvars", ".hcl"],
		rootMarkers: [".terraform", ".git"],
	},
] as const;

type ServerConfig = (typeof SERVER_CONFIGS)[number];

type SymbolMatch = {
	name: string;
	fullName: string;
	kind: string;
	path: string;
	line: number;
	character: number;
	containerName?: string;
};

type LspResponse = {
	id?: number | string;
	method?: string;
	params?: any;
	result?: any;
	error?: { code: number; message: string; data?: any };
};

class LspClient {
	private readonly server: ServerConfig;
	private readonly command: string;
	private readonly rootDir: string;
	private readonly rootUri: string;
	private readonly process: ChildProcessWithoutNullStreams;
	private readonly pending = new Map<
		number,
		{
			resolve: (value: any) => void;
			reject: (reason?: unknown) => void;
			timer: ReturnType<typeof setTimeout>;
			method: string;
		}
	>();
	private readonly stderrLines: string[] = [];
	private readonly openDocuments = new Map<string, { version: number; text: string }>();
	private nextId = 1;
	private buffer = Buffer.alloc(0);
	private initialized = false;

	constructor(server: ServerConfig, rootDir: string) {
		this.server = server;
		this.rootDir = rootDir;
		this.rootUri = toFileUri(rootDir);
		this.command = resolveCommand(server.command);
		this.process = spawn(this.command, server.args, {
			cwd: rootDir,
			stdio: ["pipe", "pipe", "pipe"],
		});
		this.process.stdout.on("data", (chunk: Buffer) => this.handleStdout(chunk));
		this.process.stderr.on("data", (chunk: Buffer) => this.handleStderr(chunk));
		this.process.on("exit", (code, signal) => {
			const reason = `LSP server exited (${this.server.id}) code=${code ?? "null"} signal=${signal ?? "null"}`;
			for (const pending of this.pending.values()) {
				clearTimeout(pending.timer);
				pending.reject(new Error(`${reason}\n${this.getStderrSummary()}`));
			}
			this.pending.clear();
		});
		this.process.on("error", (error) => {
			for (const pending of this.pending.values()) {
				clearTimeout(pending.timer);
				pending.reject(error);
			}
			this.pending.clear();
		});
	}

	async initialize() {
		if (this.initialized) return;
		await this.request("initialize", {
			processId: process.pid,
			rootUri: this.rootUri,
			rootPath: this.rootDir,
			workspaceFolders: [{ uri: this.rootUri, name: basename(this.rootDir) }],
			clientInfo: { name: "pi-lsp-symbols", version: "0.1.0" },
			capabilities: {
				workspace: {
					applyEdit: false,
					configuration: true,
					workspaceFolders: true,
					symbol: { dynamicRegistration: false },
				},
				textDocument: {
					documentSymbol: {
						dynamicRegistration: false,
						hierarchicalDocumentSymbolSupport: true,
						symbolKind: { valueSet: Object.keys(SYMBOL_KIND_NAMES).map(Number) },
					},
					synchronization: {
						didSave: true,
						dynamicRegistration: false,
						willSave: false,
						willSaveWaitUntil: false,
					},
				},
			},
		});
		this.notify("initialized", {});
		this.initialized = true;
	}

	async openDocument(filePath: string) {
		const uri = toFileUri(filePath);
		const text = readFileSync(filePath, "utf8");
		const existing = this.openDocuments.get(uri);
		if (!existing) {
			this.openDocuments.set(uri, { version: 1, text });
			this.notify("textDocument/didOpen", {
				textDocument: {
					uri,
					languageId: languageIdFromPath(filePath),
					version: 1,
					text,
				},
			});
			return;
		}
		if (existing.text === text) return;
		const version = existing.version + 1;
		this.openDocuments.set(uri, { version, text });
		this.notify("textDocument/didChange", {
			textDocument: { uri, version },
			contentChanges: [{ text }],
		});
	}

	async documentSymbols(filePath: string) {
		return this.request("textDocument/documentSymbol", {
			textDocument: { uri: toFileUri(filePath) },
		});
	}

	async workspaceSymbols(query: string) {
		return this.request("workspace/symbol", { query });
	}

	async shutdown() {
		if (this.process.killed) return;
		try {
			await this.request("shutdown", null, 3000);
		} catch {
			// ignore
		}
		try {
			this.notify("exit", null);
		} catch {
			// ignore
		}
		this.process.kill();
	}

	getStderrSummary() {
		if (this.stderrLines.length === 0) return "No stderr output from LSP server.";
		return `Recent stderr from ${this.server.id}:\n${this.stderrLines.join("\n")}`;
	}

	private request(method: string, params: any, timeoutMs = LSP_TIMEOUT_MS): Promise<any> {
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`Timed out waiting for LSP response: ${method}`));
			}, timeoutMs);
			this.pending.set(id, { resolve, reject, timer, method });
			this.send({ jsonrpc: "2.0", id, method, params });
		});
	}

	private notify(method: string, params: any) {
		this.send({ jsonrpc: "2.0", method, params });
	}

	private send(payload: any) {
		const json = JSON.stringify(payload);
		const body = Buffer.from(json, "utf8");
		const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "utf8");
		this.process.stdin.write(Buffer.concat([header, body]));
	}

	private handleStdout(chunk: Buffer) {
		this.buffer = Buffer.concat([this.buffer, chunk]);
		while (true) {
			const headerEnd = this.buffer.indexOf("\r\n\r\n");
			if (headerEnd === -1) return;
			const headerText = this.buffer.subarray(0, headerEnd).toString("utf8");
			const contentLengthHeader = headerText
				.split("\r\n")
				.find((line) => line.toLowerCase().startsWith("content-length:"));
			if (!contentLengthHeader) {
				throw new Error(`Invalid LSP header from ${this.server.id}`);
			}
			const contentLength = Number(contentLengthHeader.split(":")[1]?.trim() ?? "0");
			const messageStart = headerEnd + 4;
			const messageEnd = messageStart + contentLength;
			if (this.buffer.length < messageEnd) return;
			const messageText = this.buffer.subarray(messageStart, messageEnd).toString("utf8");
			this.buffer = this.buffer.subarray(messageEnd);
			this.handleMessage(JSON.parse(messageText) as LspResponse);
		}
	}

	private handleMessage(message: LspResponse) {
		if (typeof message.id !== "undefined" && typeof message.method === "string") {
			this.handleServerRequest(message);
			return;
		}
		if (typeof message.id !== "undefined") {
			const pending = this.pending.get(Number(message.id));
			if (!pending) return;
			clearTimeout(pending.timer);
			this.pending.delete(Number(message.id));
			if (message.error) {
				pending.reject(
					new Error(`LSP error for ${pending.method}: ${message.error.message}\n${this.getStderrSummary()}`),
				);
				return;
			}
			pending.resolve(message.result);
		}
	}

	private handleServerRequest(message: LspResponse) {
		const respond = (result: any) => {
			this.send({ jsonrpc: "2.0", id: message.id, result });
		};
		const method = message.method;
		if (method === "workspace/configuration") {
			const items = Array.isArray(message.params?.items) ? message.params.items : [];
			respond(items.map(() => ({})));
			return;
		}
		if (method === "workspace/workspaceFolders") {
			respond([{ uri: this.rootUri, name: basename(this.rootDir) }]);
			return;
		}
		if (
			method === "client/registerCapability" ||
			method === "client/unregisterCapability" ||
			method === "window/workDoneProgress/create"
		) {
			respond(null);
			return;
		}
		this.send({
			jsonrpc: "2.0",
			id: message.id,
			error: { code: -32601, message: `Unsupported client method: ${method}` },
		});
	}

	private handleStderr(chunk: Buffer) {
		const text = chunk.toString("utf8");
		for (const line of text.split(/\r?\n/).filter(Boolean)) {
			this.stderrLines.push(line);
			if (this.stderrLines.length > MAX_STDERR_LINES) this.stderrLines.shift();
		}
	}
}

function resolveCommand(command: string) {
	const masonCommand = join(MASON_BIN_DIR, command);
	return existsSync(masonCommand) ? masonCommand : command;
}

function toFileUri(filePath: string) {
	const normalized = resolve(filePath).replace(/\\/g, "/");
	return `file://${encodeURI(normalized.startsWith("/") ? normalized : `/${normalized}`)}`;
}

function fromFileUri(uri: string) {
	if (!uri.startsWith("file://")) return uri;
	return decodeURI(uri.replace(/^file:\/\//, ""));
}

function isFile(path: string) {
	try {
		return statSync(path).isFile();
	} catch {
		return false;
	}
}

function isDirectory(path: string) {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}

function resolveInputPath(inputPath: string, cwd: string) {
	return isAbsolute(inputPath) ? inputPath : resolve(cwd, inputPath);
}

function languageIdFromPath(filePath: string) {
	const ext = extname(filePath).toLowerCase();
	if ([".ts", ".mts", ".cts"].includes(ext)) return "typescript";
	if ([".tsx"].includes(ext)) return "typescriptreact";
	if ([".js", ".mjs", ".cjs"].includes(ext)) return "javascript";
	if ([".jsx"].includes(ext)) return "javascriptreact";
	if (ext === ".go") return "go";
	if (ext === ".lua") return "lua";
	if ([".json", ".jsonc"].includes(ext)) return ext.slice(1);
	if ([".yaml", ".yml"].includes(ext)) return "yaml";
	if ([".md", ".markdown", ".mdx"].includes(ext)) return "markdown";
	if (ext === ".toml") return "toml";
	if ([".tf", ".tfvars", ".hcl"].includes(ext)) return "terraform";
	return "plaintext";
}

function findServerByIdOrCommand(value?: string | null) {
	if (!value) return undefined;
	return SERVER_CONFIGS.find((server) => server.id === value || server.command === value);
}

function findServerForFile(filePath: string) {
	const ext = extname(filePath).toLowerCase();
	return SERVER_CONFIGS.find((server) => server.extensions.includes(ext));
}

function findServerForDirectory(dirPath: string, language?: string | null) {
	if (language) {
		return SERVER_CONFIGS.find((server) => server.languages.includes(language));
	}
	let current = dirPath;
	while (true) {
		for (const server of SERVER_CONFIGS) {
			for (const marker of server.rootMarkers) {
				if (marker === ".git") continue;
				if (existsSync(join(current, marker))) return server;
			}
		}
		const parent = dirname(current);
		if (parent === current) return undefined;
		current = parent;
	}
}

function detectRoot(startPath: string, server?: ServerConfig) {
	let current = isDirectory(startPath) ? startPath : dirname(startPath);
	const markers = server?.rootMarkers ?? [".git"];
	while (true) {
		for (const marker of markers) {
			if (existsSync(join(current, marker))) return current;
		}
		const parent = dirname(current);
		if (parent === current) return isDirectory(startPath) ? startPath : dirname(startPath);
		current = parent;
	}
}

function normalizeKinds(kinds?: string[]) {
	if (!kinds || kinds.length === 0) return undefined;
	const ids = kinds
		.map((kind) => SYMBOL_KIND_IDS[kind.trim().toLowerCase()])
		.filter((value): value is number => typeof value === "number");
	return ids.length > 0 ? new Set(ids) : undefined;
}

function flattenDocumentSymbols(symbols: any[], filePath: string, parentName?: string): SymbolMatch[] {
	const matches: SymbolMatch[] = [];
	for (const symbol of symbols ?? []) {
		const kind = SYMBOL_KIND_NAMES[symbol.kind] ?? `kind-${symbol.kind}`;
		const fullName = parentName ? `${parentName}.${symbol.name}` : symbol.name;
		const range = symbol.selectionRange ?? symbol.range;
		matches.push({
			name: symbol.name,
			fullName,
			kind,
			path: filePath,
			line: (range?.start?.line ?? 0) + 1,
			character: (range?.start?.character ?? 0) + 1,
			containerName: parentName,
		});
		if (Array.isArray(symbol.children) && symbol.children.length > 0) {
			matches.push(...flattenDocumentSymbols(symbol.children, filePath, fullName));
		}
	}
	return matches;
}

function symbolMatchFromWorkspaceSymbol(symbol: any): SymbolMatch | null {
	const location = symbol.location ?? symbol;
	const uri = location?.uri ?? location?.targetUri;
	const range = location?.range ?? location?.targetSelectionRange ?? location?.targetRange;
	if (!uri || !range) return null;
	return {
		name: symbol.name,
		fullName: symbol.containerName ? `${symbol.containerName}.${symbol.name}` : symbol.name,
		kind: SYMBOL_KIND_NAMES[symbol.kind] ?? `kind-${symbol.kind}`,
		path: fromFileUri(uri),
		line: (range.start?.line ?? 0) + 1,
		character: (range.start?.character ?? 0) + 1,
		containerName: symbol.containerName,
	};
}

function filterSymbols(symbols: SymbolMatch[], query?: string | null, kinds?: string[]) {
	const normalizedQuery = query?.trim().toLowerCase();
	const allowedKinds = normalizeKinds(kinds);
	return symbols.filter((symbol) => {
		if (normalizedQuery) {
			const haystacks = [symbol.name, symbol.fullName, symbol.containerName].filter(Boolean).join(" ").toLowerCase();
			if (!haystacks.includes(normalizedQuery)) return false;
		}
		if (allowedKinds && !allowedKinds.has(SYMBOL_KIND_IDS[symbol.kind.toLowerCase()])) return false;
		return true;
	});
}

function formatSymbols(symbols: SymbolMatch[], limit: number) {
	const shown = symbols.slice(0, limit);
	const lines = shown.map(
		(symbol, index) =>
			`${index + 1}. ${symbol.fullName} [${symbol.kind}] — ${symbol.path}:${symbol.line}:${symbol.character}`,
	);
	return { shown, text: lines.join("\n") };
}

function isCommandAvailable(command: string) {
	const masonCommand = join(MASON_BIN_DIR, command);
	if (existsSync(masonCommand)) return true;
	const result = spawnSync("bash", ["-lc", `command -v ${command}`], { encoding: "utf8" });
	return result.status === 0;
}

function summarizeAvailableServers() {
	return SERVER_CONFIGS.map((server) => {
		const command = resolveCommand(server.command);
		const available = isCommandAvailable(server.command);
		return `${available ? "✓" : "✗"} ${server.id} (${server.extensions.join(", ")}) -> ${command}`;
	}).join("\n");
}

export default function (pi: ExtensionAPI) {
	const clients = new Map<string, LspClient>();

	async function getClient(server: ServerConfig, rootDir: string) {
		const key = `${server.id}:${rootDir}`;
		let client = clients.get(key);
		if (!client) {
			client = new LspClient(server, rootDir);
			clients.set(key, client);
			await client.initialize();
		}
		return client;
	}

	pi.on("session_shutdown", async () => {
		await Promise.allSettled(Array.from(clients.values()).map((client) => client.shutdown()));
		clients.clear();
	});

	pi.registerTool({
		name: "lsp_find_symbols",
		label: "LSP Find Symbols",
		description:
			"Find methods, functions, variables, classes, and other symbols through a local LSP server. Reuses Mason-installed servers when available.",
		promptSnippet: "Search symbols through local LSP servers when the user asks for methods, variables, functions, classes, or symbol names.",
		promptGuidelines: [
			"Use lsp_find_symbols when the user wants symbol names from a source file or project and an LSP answer is more reliable than regex search.",
			"Use lsp_find_symbols with scope=document for a specific file and scope=workspace for project-wide symbol search.",
		],
		parameters: Type.Object({
			path: Type.String({
				description:
					"File or directory to inspect. For scope=document this must be a file. For scope=workspace this should be a file or directory inside the target project.",
			}),
			scope: Type.Optional(
				StringEnum(["auto", "document", "workspace"] as const, {
					description: "Search only the file, the workspace, or let the tool infer it from path.",
				}),
			),
			query: Type.Optional(
				Type.String({ description: "Optional case-insensitive symbol name filter. Recommended for workspace searches." }),
			),
			kinds: Type.Optional(
				Type.Array(
					Type.String({
						description: "Optional symbol kinds such as method, function, variable, class, interface, field, property, constant.",
					}),
				),
			),
			language: Type.Optional(
				Type.String({
					description:
						"Optional language hint for directory-based workspace searches, e.g. typescript, go, lua, json, yaml, markdown, toml, terraform.",
				}),
			),
			server: Type.Optional(
				Type.String({
					description:
						"Optional explicit LSP server override, e.g. vtsls, gopls, lua-language-server, vscode-json-language-server.",
				}),
			),
			limit: Type.Optional(Type.Number({ description: "Maximum number of matches to return", default: 50 })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const inputPath = resolveInputPath(params.path, ctx.cwd);
			if (!existsSync(inputPath)) {
				throw new Error(`Path does not exist: ${inputPath}`);
			}

			const scope = params.scope ?? "auto";
			const effectiveScope = scope === "auto" ? (isFile(inputPath) ? "document" : "workspace") : scope;
			if (effectiveScope === "document" && !isFile(inputPath)) {
				throw new Error(`scope=document requires a file path: ${inputPath}`);
			}
			if (effectiveScope === "workspace" && !params.query?.trim()) {
				throw new Error("scope=workspace requires a query to avoid huge result sets.");
			}

			const server =
				findServerByIdOrCommand(params.server) ??
				(isFile(inputPath) ? findServerForFile(inputPath) : findServerForDirectory(inputPath, params.language));
			if (!server) {
				throw new Error(
					`Could not infer an LSP server for ${inputPath}. Pass server explicitly or provide a language hint. Supported servers:\n${summarizeAvailableServers()}`,
				);
			}

			if (!isCommandAvailable(server.command)) {
				throw new Error(`LSP server command is not available: ${server.command}`);
			}

			const rootDir = detectRoot(inputPath, server);
			const client = await getClient(server, rootDir);
			const limit = Math.max(1, Math.min(200, Math.trunc(params.limit ?? 50)));

			let symbols: SymbolMatch[] = [];
			if (effectiveScope === "document") {
				await client.openDocument(inputPath);
				const result = await client.documentSymbols(inputPath);
				if (Array.isArray(result) && result.length > 0 && "selectionRange" in result[0]) {
					symbols = flattenDocumentSymbols(result, inputPath);
				} else if (Array.isArray(result)) {
					symbols = result
						.map((symbol) => symbolMatchFromWorkspaceSymbol(symbol))
						.filter((symbol): symbol is SymbolMatch => Boolean(symbol));
				}
			} else {
				const result = await client.workspaceSymbols(params.query?.trim() ?? "");
				symbols = (Array.isArray(result) ? result : [])
					.map((symbol) => symbolMatchFromWorkspaceSymbol(symbol))
					.filter((symbol): symbol is SymbolMatch => Boolean(symbol));
			}

			const filtered = filterSymbols(symbols, params.query, params.kinds);
			const { shown, text } = formatSymbols(filtered, limit);
			const summary =
				shown.length === 0
					? `No symbols found via ${server.id} (${effectiveScope}).`
					: `Found ${filtered.length} symbol(s) via ${server.id} (${effectiveScope}) in ${rootDir}.`;

			return {
				content: [{ type: "text", text: shown.length === 0 ? summary : `${summary}\n${text}` }],
				details: {
					server: server.id,
					command: resolveCommand(server.command),
					rootDir,
					scope: effectiveScope,
					count: filtered.length,
					returned: shown.length,
					matches: shown,
				},
			};
		},
	});

	pi.registerCommand("lsp-servers", {
		description: "List LSP servers available to the lsp-symbols extension",
		handler: async (_args, ctx) => {
			ctx.ui.notify(`lsp-symbols\n${summarizeAvailableServers()}`, "info");
		},
	});
}
