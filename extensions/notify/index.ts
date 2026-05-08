/**
 * Pi Notify Extension
 *
 * Sends iTerm2 notification + bell when pi becomes idle and the pane is unfocused.
 * Uses terminal focus reporting (CSI ?1004h) to detect focus state.
 */

import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { writeSync, openSync } from "fs";
import { homedir } from "os";

let ttyFd: number | null = null;
let isFocused = true;

function writeTty(data: string): void {
  try {
    if (ttyFd === null) {
      ttyFd = openSync("/dev/tty", "w");
    }
    writeSync(ttyFd, data);
  } catch {
    process.stdout.write(data);
  }
}

function handleStdin(chunk: Buffer) {
  const str = chunk.toString("binary");
  if (str.includes("\x1b[I")) isFocused = true;
  if (str.includes("\x1b[O")) isFocused = false;
}

export default function (pi: ExtensionAPI) {
  writeTty("\x1b[?1004h");
  process.stdin.prependListener("data", handleStdin);

  pi.on("agent_end", async () => {
    const cwd = process.cwd().replace(homedir(), "~");
    if (!isFocused) {
      writeTty(`\x1b]9;π:${cwd} is finished.\x07`);
      writeTty("\x07");
    }
  });

  pi.on("session_shutdown", async () => {
    writeTty("\x1b[?1004l");
    process.stdin.removeListener("data", handleStdin);
  });
}
