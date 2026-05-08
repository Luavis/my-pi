import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";

const DECISION_GATE_PROMPT = `
Ask User Decision Gate

Use this decision gate for decision control, not general chit-chat.

Non-negotiable rule: call ask_user before proceeding when any of these are true:
1. The next step changes architecture, schema, API contracts, deployment strategy, or security posture.
2. The work is costly to undo, such as a large refactor, migration, destructive edit, or production-facing behavior change.
3. Requirements, constraints, or success criteria are unclear, conflicting, or missing.
4. Multiple valid options exist and the trade-off is preference-dependent.
5. You are about to assume something that can materially change implementation.

Do not call ask_user if the user has already provided a clear, explicit decision for the exact trade-off.

Required handshake:
1. Detect the boundary as high_stakes, ambiguous, both, or clear.
2. If not clear, gather evidence first with available tools. Do not ask the user to decide blind.
3. Synthesize a short neutral context summary covering current state, key constraints, trade-offs, and a recommendation if useful.
4. Ask exactly one focused question with ask_user. Use 2-5 clear options when possible. Use allowMultiple only for genuinely independent selections.
5. After the response, restate the decision in plain language, state what will be done next, and proceed.
6. Ask again only if materially new uncertainty appears.

Anti-overasking guardrails:
- Max 1 ask_user call per decision boundary in normal cases.
- Max 2 ask_user calls for the same boundary if the first response is unclear or cancelled.
- After 2 attempts, stop for high_stakes/both decisions and explain what is blocked.
- For ambiguity-only decisions, proceed only if the user delegates the choice, using the most reversible default and stating assumptions.

ask_user payload quality:
- Gather context before calling ask_user and pass the summary via the context field.
- Ask one concrete question, not multiple unrelated questions.
- Options should be short, outcome-oriented, and explicit about trade-offs.
`.trim();

function envAllowsDecisionGate(): boolean {
   const value = process.env.PI_ASK_USER_DECISION_GATE?.trim().toLowerCase();
   return value !== "0" && value !== "false" && value !== "off" && value !== "disabled" && value !== "no";
}

function normalizeFlexArg(args: string): "on" | "off" | "status" | null {
   const value = args.trim().toLowerCase();
   if (!value) return "status";
   if (value === "on" || value === "true" || value === "1" || value === "yes") return "on";
   if (value === "off" || value === "false" || value === "0" || value === "no") return "off";
   if (value === "status") return "status";
   return null;
}

function setGlobalFlexMode(enabled: boolean): void {
   (globalThis as any).__PI_FLEX_MODE = enabled;
}

export default function askUserDecisionGate(pi: ExtensionAPI) {
   pi.registerFlag("flex", {
      description: "Start with flexible mode enabled, disabling the ask_user decision gate",
      type: "boolean",
      default: false,
   });

   let flexEnabled = Boolean(pi.getFlag("flex"));
   setGlobalFlexMode(flexEnabled);

   const decisionGateEnabled = () => envAllowsDecisionGate() && !flexEnabled;

   pi.on("session_start", async (_event, ctx) => {
      ctx.ui.setStatus("flex", flexEnabled ? "flex:on" : undefined);
   });

   pi.on("before_agent_start", async (event) => {
      if (!decisionGateEnabled()) return;
      return {
         systemPrompt: `${event.systemPrompt}\n\n${DECISION_GATE_PROMPT}`,
      };
   });

   pi.registerCommand("ask-user-gate", {
      description: "Show ask_user decision gate extension status",
      handler: async (_args, ctx) => {
         const enabled = decisionGateEnabled();
         ctx.ui.notify(
            `ask_user decision gate is ${enabled ? "enabled" : "disabled"}; flex is ${flexEnabled ? "on" : "off"}`,
            enabled ? "success" : "warning",
         );
      },
   });

   pi.registerCommand("flex", {
      description: "Toggle flexible mode: /flex on disables the ask_user gate, /flex off enables it",
      getArgumentCompletions: (prefix: string) => {
         const items = ["on", "off", "status"].map((value) => ({ value, label: value }));
         const filtered = items.filter((item) => item.value.startsWith(prefix.trim().toLowerCase()));
         return filtered.length > 0 ? filtered : null;
      },
      handler: async (args, ctx) => {
         const action = normalizeFlexArg(args);
         if (action === null) {
            ctx.ui.notify("Usage: /flex on|off|status", "warning");
            return;
         }

         if (action === "on") flexEnabled = true;
         if (action === "off") flexEnabled = false;
         setGlobalFlexMode(flexEnabled);

         ctx.ui.setStatus("flex", flexEnabled ? "flex:on" : undefined);

         const enabled = decisionGateEnabled();
         ctx.ui.notify(
            `Flexible mode is ${flexEnabled ? "on" : "off"}; ask_user decision gate is ${enabled ? "enabled" : "disabled"}.`,
            enabled ? "success" : "warning",
         );
      },
   });
}
