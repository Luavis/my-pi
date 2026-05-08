import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { StringEnum } from "@mariozechner/pi-ai";
import { Text } from "@mariozechner/pi-tui";
import { Type } from "typebox";

const headersSchema = Type.Optional(Type.Record(Type.String(), Type.String()));

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "http_fetch",
    label: "HTTP Fetch",
    description: "Make an HTTP/HTTPS request using Node fetch() (no curl).",
    promptSnippet: "Make HTTP/HTTPS requests directly (GET/POST/etc.) and return status + response body.",
    promptGuidelines: [
      "Use http_fetch instead of bash/curl when you need to call an HTTP/HTTPS endpoint.",
      "Prefer GET for retrieval; use POST/PUT/PATCH for writes; include headers like Authorization when required.",
      "Set maxResponseBytes to avoid pulling huge responses into context.",
    ],
    parameters: Type.Object({
      url: Type.String({ description: "Full URL (http/https)." }),
      method: Type.Optional(
        StringEnum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const, {
          description: "HTTP method (default GET).",
        }),
      ),
      query: Type.Optional(
        Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()]), {
          description: "Query params appended to the URL.",
        }),
      ),
      headers: headersSchema,
      body: Type.Optional(Type.String({ description: "Request body as text." })),
      json: Type.Optional(Type.Any({ description: "If provided, JSON.stringify() and set Content-Type if missing." })),
      timeoutMs: Type.Optional(Type.Number({ description: "Request timeout in ms (default 30000)." })),
      maxResponseBytes: Type.Optional(
        Type.Number({ description: "Max bytes to read from response body (default 1_000_000)." }),
      ),
      responseType: Type.Optional(
        StringEnum(["auto", "text", "base64"] as const, {
          description: "How to decode the response body (default auto).",
        }),
      ),
      redirect: Type.Optional(
        StringEnum(["follow", "error", "manual"] as const, {
          description: "Redirect handling (default follow).",
        }),
      ),
    }),

    renderCall(args, theme, context) {
      const method = typeof args.method === "string" ? args.method : "GET";
      const requestUrl = formatRequestUrl(args);
      const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
      text.setText(`${theme.fg("toolTitle", theme.bold("http_fetch"))} ${theme.fg("muted", method)} ${theme.fg("dim", requestUrl)}`);
      return text;
    },

    renderResult(result, _options, _theme, context) {
      const content = result.content?.find((item: any) => item?.type === "text") as { text?: string } | undefined;
      let text = content?.text ?? "";

      const firstLineEnd = text.indexOf("\n");
      const firstLine = firstLineEnd === -1 ? text : text.slice(0, firstLineEnd);
      if (firstLine.startsWith("http_fetch ")) {
        text = firstLineEnd === -1 ? "" : text.slice(firstLineEnd + 1);
      }

      const component = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
      component.setText(text);
      return component;
    },

    async execute(toolCallId, params, signal) {
      const timeoutMs = params.timeoutMs ?? 30_000;
      const maxResponseBytes = params.maxResponseBytes ?? 1_000_000;
      const method = params.method ?? "GET";
      const redirect = params.redirect ?? "follow";
      const responseType = params.responseType ?? "auto";

      const url = new URL(params.url);
      if (params.query) {
        for (const [k, v] of Object.entries(params.query)) {
          url.searchParams.set(k, String(v));
        }
      }

      const headers = new Headers(params.headers ?? {});

      let body: string | undefined = params.body;
      if (params.json !== undefined) {
        body = JSON.stringify(params.json);
        if (!headers.has("content-type")) headers.set("content-type", "application/json");
      }

      const ac = new AbortController();
      const timeout = setTimeout(() => ac.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
      const onAbort = () => ac.abort(signal?.reason ?? new Error("Aborted"));
      signal?.addEventListener("abort", onAbort);

      try {
        if (url.protocol !== "http:" && url.protocol !== "https:") {
          throw new Error(`Only http/https URLs are allowed (got ${url.protocol})`);
        }

        const res = await fetch(url, {
          method,
          headers,
          body: body === undefined || method === "GET" || method === "HEAD" ? undefined : body,
          redirect,
          signal: ac.signal,
        });

        const headerObj: Record<string, string> = {};
        res.headers.forEach((value, key) => {
          headerObj[key] = value;
        });

        // Read with cap
        const reader = res.body?.getReader();
        let received = 0;
        let truncated = false;
        const chunks: Uint8Array[] = [];

        if (reader) {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (!value) continue;

            if (received + value.byteLength > maxResponseBytes) {
              const remaining = Math.max(0, maxResponseBytes - received);
              if (remaining > 0) chunks.push(value.subarray(0, remaining));
              received = maxResponseBytes;
              truncated = true;
              try {
                await reader.cancel();
              } catch {
                // ignore
              }
              break;
            }

            chunks.push(value);
            received += value.byteLength;
          }
        }

        const buf = chunks.length === 1 ? chunks[0] : concat(chunks, received);

        const contentType = res.headers.get("content-type") ?? "";
        const shouldText =
          responseType === "text" ||
          (responseType === "auto" &&
            (contentType.startsWith("text/") || contentType.includes("json") || contentType.includes("xml")));

        let bodyText: string;
        let bodyBase64: string | undefined;

        if (shouldText) {
          bodyText = new TextDecoder("utf-8", { fatal: false }).decode(buf);
        } else {
          bodyBase64 = Buffer.from(buf).toString("base64");
          bodyText = bodyBase64;
        }

        const requestLine = `http_fetch ${method} ${url.toString()}`;
        const statusLine = `HTTP ${res.status} ${res.statusText}`.trimEnd();
        const truncLine = truncated ? `\n\n[truncated to ${maxResponseBytes} bytes]` : "";

        return {
          content: [{ type: "text", text: `${requestLine}\n${statusLine}\n\n${bodyText}${truncLine}` }],
          details: {
            toolCallId,
            url: url.toString(),
            finalUrl: res.url,
            ok: res.ok,
            status: res.status,
            statusText: res.statusText,
            redirected: res.redirected,
            headers: headerObj,
            contentType,
            bytes: received,
            truncated,
            responseType: shouldText ? "text" : "base64",
            bodyBase64: shouldText ? undefined : bodyBase64,
          },
        };
      } catch (err: any) {
        const requestLine = (() => {
          try {
            return `http_fetch ${method} ${url.toString()}`;
          } catch {
            return `http_fetch ${method} ${params.url}`;
          }
        })();

        return {
          content: [{ type: "text", text: `${requestLine}\nhttp_fetch error: ${err?.message ?? String(err)}` }],
          isError: true,
          details: { toolCallId, error: err?.stack ?? String(err) },
        };
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", onAbort);
      }
    },
  });
}

function formatRequestUrl(args: any) {
  if (typeof args?.url !== "string") return "";

  try {
    const url = new URL(args.url);
    if (args.query && typeof args.query === "object") {
      for (const [k, v] of Object.entries(args.query)) {
        url.searchParams.set(k, String(v));
      }
    }
    return url.toString();
  } catch {
    return args.url;
  }
}

function concat(chunks: Uint8Array[], total: number) {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}
