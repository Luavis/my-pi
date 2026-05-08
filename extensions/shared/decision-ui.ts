import type { Theme } from "@mariozechner/pi-coding-agent";
import { Container, type Component, Key, matchesKey, Spacer, Text, truncateToWidth, wrapTextWithAnsi } from "@mariozechner/pi-tui";

export const BOX_BORDER_LEFT = "│ ";
export const BOX_BORDER_RIGHT = " │";
export const BOX_BORDER_OVERHEAD = BOX_BORDER_LEFT.length + BOX_BORDER_RIGHT.length;

export class BoxBorderTop implements Component {
   private color: (s: string) => string;
   private title?: string;
   private titleColor?: (s: string) => string;

   constructor(color: (s: string) => string, title?: string, titleColor?: (s: string) => string) {
      this.color = color;
      this.title = title;
      this.titleColor = titleColor;
   }

   invalidate(): void { }

   render(width: number): string[] {
      const inner = Math.max(0, width - 2);
      if (!this.title || inner < this.title.length + 4) {
         return [this.color(`╭${"─".repeat(inner)}╮`)];
      }
      const label = ` ${this.title} `;
      const remaining = inner - 1 - label.length;
      const titleStyle = this.titleColor ?? this.color;
      return [this.color("╭─") + titleStyle(label) + this.color("─".repeat(Math.max(0, remaining)) + "╮")];
   }
}

export class BoxBorderBottom implements Component {
   private color: (s: string) => string;
   private label?: string;
   private labelColor?: (s: string) => string;

   constructor(color: (s: string) => string, label?: string, labelColor?: (s: string) => string) {
      this.color = color;
      this.label = label;
      this.labelColor = labelColor;
   }

   invalidate(): void { }

   render(width: number): string[] {
      const inner = Math.max(0, width - 2);
      if (!this.label || inner < this.label.length + 4) {
         return [this.color(`╰${"─".repeat(inner)}╯`)];
      }
      const tag = ` ${this.label} `;
      const leftDashes = inner - tag.length - 1;
      const style = this.labelColor ?? this.color;
      return [this.color("╰" + "─".repeat(Math.max(0, leftDashes))) + style(tag) + this.color("─╯")];
   }
}

class BinaryApprovalComponent extends Container {
   private title: string;
   private reason: string;
   private body: string;
   private approveLabel: string;
   private denyLabel: string;
   private theme: Theme;
   private selectedIndex = 1;
   private onDone: (result: boolean | null) => void;

   constructor(
      title: string,
      reason: string,
      body: string,
      approveLabel: string,
      denyLabel: string,
      theme: Theme,
      onDone: (result: boolean | null) => void,
   ) {
      super();
      this.title = title;
      this.reason = reason;
      this.body = body;
      this.approveLabel = approveLabel;
      this.denyLabel = denyLabel;
      this.theme = theme;
      this.onDone = onDone;
   }

   handleInput(data: string): void {
      if (matchesKey(data, Key.escape)) {
         this.onDone(false);
         return;
      }
      if (matchesKey(data, Key.left) || matchesKey(data, Key.right) || matchesKey(data, Key.tab)) {
         this.selectedIndex = this.selectedIndex === 0 ? 1 : 0;
         this.invalidate();
         return;
      }
      if (matchesKey(data, Key.enter)) {
         this.onDone(this.selectedIndex === 0);
      }
   }

   render(width: number): string[] {
      const border = (s: string) => this.theme.fg("accent", s);
      const innerWidth = Math.max(1, width - BOX_BORDER_OVERHEAD);
      const lines: string[] = [];
      lines.push(new BoxBorderTop(border, this.title, (s: string) => this.theme.fg("dim", this.theme.bold(s))).render(width)[0] ?? "");
      lines.push(this.wrapInner(this.theme.fg("warning", this.theme.bold("Approval required")), innerWidth));
      lines.push(this.wrapInner(`${this.theme.fg("accent", "Reason:")} ${this.theme.fg("text", this.reason)}`, innerWidth));
      lines.push(this.wrapInner("", innerWidth));
      for (const line of wrapTextWithAnsi(this.body, Math.max(10, innerWidth))) {
         lines.push(this.wrapInner(this.theme.fg("muted", line), innerWidth));
      }
      lines.push(this.wrapInner("", innerWidth));
      lines.push(this.wrapInner(this.renderButtons(innerWidth), innerWidth));
      lines.push(this.wrapInner(this.theme.fg("dim", "←/→ switch • enter confirm • esc deny"), innerWidth));
      lines.push(new BoxBorderBottom(border).render(width)[0] ?? "");
      return lines;
   }

   invalidate(): void { }

   private wrapInner(line: string, innerWidth: number): string {
      const border = (s: string) => this.theme.fg("accent", s);
      const padded = truncateToWidth(line, innerWidth, "", true);
      return `${border(BOX_BORDER_LEFT)}${padded}${border(BOX_BORDER_RIGHT)}`;
   }

   private renderButtons(width: number): string {
      const approve = this.selectedIndex === 0
         ? this.theme.bg("selectedBg", this.theme.fg("success", ` ${this.approveLabel} `))
         : this.theme.fg("success", ` ${this.approveLabel} `);
      const deny = this.selectedIndex === 1
         ? this.theme.bg("selectedBg", this.theme.fg("error", ` ${this.denyLabel} `))
         : this.theme.fg("error", ` ${this.denyLabel} `);
      return truncateToWidth(`${approve}  ${deny}`, width, "");
   }
}

export async function requestBinaryApproval(
   ctx: any,
   params: {
      title: string;
      reason: string;
      body: string;
      approveLabel: string;
      denyLabel: string;
   },
): Promise<boolean> {
   if (!ctx.hasUI) return false;

   if (typeof ctx.ui.custom === "function") {
      const result = await ctx.ui.custom<boolean | null>(
         (_tui: unknown, theme: Theme, _keybindings: unknown, done: (result: boolean | null) => void) =>
            new BinaryApprovalComponent(
               params.title,
               params.reason,
               params.body,
               params.approveLabel,
               params.denyLabel,
               theme,
               done,
            ),
         {
            overlay: true,
            overlayOptions: {
               anchor: "center",
               width: "92%",
               minWidth: 40,
               maxHeight: "80%",
               margin: 1,
            },
         },
      );
      if (typeof result === "boolean") return result;
   }

   if (typeof ctx.ui.select === "function") {
      const choice = await ctx.ui.select(
         `${params.title}\n\nReason: ${params.reason}\n\n${params.body}`,
         [params.approveLabel, params.denyLabel],
      );
      return choice === params.approveLabel;
   }

   return false;
}
