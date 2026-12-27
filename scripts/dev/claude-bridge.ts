/**
 * Local development only: Grasp's model calls answered by the Claude Code
 * signed in on this machine (`claude -p`, on its subscription), so running
 * the stack locally, a simulation included, costs nothing at OpenAI,
 * Mistral or Anthropic's API. Connect sends every fixed provider's request
 * here instead of the provider's own host, as its on-prem relay does
 * (connect's src/ai/ai-endpoint-route.ts `AI_PROVIDER_ORIGIN`, the e2e stack's
 * fake providers the same way): a chat request (Anthropic messages, chat
 * completions, OpenAI responses) is put to `claude -p` as one prompt and
 * its answer streamed back in that API's own shape; anything else (speech,
 * an agent's token, a recording to write down) goes on to the provider it
 * was meant for, unchanged. Structured answers need nothing of their own:
 * core asks for JSON in the prompt and reads it from the text (models/models.ts).
 *
 * Run beside the stack, and start the stack with the relay named:
 *
 *   node scripts/dev/claude-bridge.ts            (listens on 127.0.0.1:8899)
 *   DEV_AI_RELAY=http://127.0.0.1:8899 PATH="$PWD/node_modules/.bin:$PATH" node scripts/dev/dev.ts
 *
 * Never in a deployment: connect takes a relay only on a private host its
 * own config names (`AI_PRIVATE_HOSTS`), set by apps/core's `dev:start`
 * from `DEV_AI_RELAY` alone.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";

import { streamParts } from "../../apps/core/test/provider-streams.ts";

/** Where the bridge listens. */
const port = Number(process.env.CLAUDE_BRIDGE_PORT ?? 8899);
/** How many `claude -p` run at once, at most: the rest wait their turn. */
const most = Number(process.env.CLAUDE_BRIDGE_PARALLEL ?? 4);
/** How long one answer may take before it is given up, in ms. */
const answerMs = 5 * 60_000;

type Api = "anthropic-messages" | "openai-completions" | "openai-responses";

/** The chat API a request's path names; none for anything else. */
const apiOf = (path: string): Api | undefined => {
  if (path.startsWith("/v1/messages")) {
    return "anthropic-messages";
  }
  if (path.startsWith("/v1/chat/completions")) {
    return "openai-completions";
  }
  return path.startsWith("/v1/responses") ? "openai-responses" : undefined;
};

/** A message's text, from a string or a list of parts, whatever the API calls its text parts. */
const textOf = (content: unknown): string => {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((part: unknown) => {
      if (typeof part === "string") {
        return part;
      }
      if (typeof part === "object" && part !== null && "text" in part) {
        return typeof part.text === "string" ? part.text : "";
      }
      return "";
    })
    .filter((text) => text !== "")
    .join("\n");
};

/** One turn of the conversation, as the prompt names it. */
interface Turn {
  role: string;
  text: string;
}

/** The objects in a list, as a request's messages come. */
const listed = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is Record<string, unknown> =>
          typeof item === "object" && item !== null
      )
    : [];

/** A role as the request names it. */
const roleOf = (value: unknown): string =>
  typeof value === "string" ? value : "user";

/** What a chat request asks: its instructions and its turns, in order. */
const askedOf = (
  api: Api,
  body: Record<string, unknown>
): { system: string; turns: Turn[] } => {
  if (api === "anthropic-messages") {
    return {
      system: textOf(body.system),
      turns: listed(body.messages).map((message) => ({
        role: roleOf(message.role),
        text: textOf(message.content),
      })),
    };
  }
  let items = listed(body.messages);
  if (api === "openai-responses") {
    items =
      typeof body.input === "string"
        ? [{ role: "user", content: body.input }]
        : listed(body.input);
  }
  const system = [
    typeof body.instructions === "string" ? body.instructions : "",
    ...items
      .filter(({ role }) => role === "system" || role === "developer")
      .map(({ content }) => textOf(content)),
  ]
    .filter((text) => text !== "")
    .join("\n\n");
  return {
    system,
    turns: items
      .filter(({ role }) => role !== "system" && role !== "developer")
      .map((item) => ({
        role: roleOf(item.role),
        text: textOf(item.content),
      })),
  };
};

/** The request as one prompt: the conversation so far, and what to answer. */
const promptOf = ({ turns }: { turns: Turn[] }): string => {
  if (turns.length === 1 && turns[0]?.role === "user") {
    return turns[0].text;
  }
  return [
    "Here is the conversation so far. Write the assistant's next message, and only that.",
    "",
    ...turns.map(({ role, text }) => `<${role}>\n${text}\n</${role}>`),
  ].join("\n");
};

let running = 0;
const waiting: (() => void)[] = [];

/** Runs `then` once fewer than `most` answers are being written. */
const inTurn = async <T>(then: () => Promise<T>): Promise<T> => {
  if (running >= most) {
    const { promise, resolve } = Promise.withResolvers<null>();
    waiting.push(() => {
      resolve(null);
    });
    await promise;
  }
  running += 1;
  try {
    return await then();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
};

/** The environment `claude -p` runs in: this one, less what a Claude session that started it set. */
const ownEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        !name.startsWith("CLAUDE") &&
        !name.startsWith("ANTHROPIC") &&
        name !== "CLAUDECODE"
    )
  );

/** What `claude -p` answers `prompt` with, under `system`, with no tools and nothing kept. */
const claude = async (system: string, prompt: string): Promise<string> =>
  await inTurn(async () => {
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    const child = spawn(
      "claude",
      [
        "-p",
        "--output-format",
        "json",
        "--tools",
        "",
        "--no-session-persistence",
        ...(system === "" ? [] : ["--system-prompt", system]),
      ],
      // Out of any project, so no CLAUDE.md or settings of one are read; and on this machine's own
      // sign-in, never a Claude session's that started the bridge (its variables are left out).
      { cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"], env: ownEnv() }
    );
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => {
      out.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      err.push(chunk);
    });
    const timer = setTimeout(() => {
      child.kill();
    }, answerMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      const text = Buffer.concat(out).toString("utf-8");
      try {
        const parsed: unknown = JSON.parse(text);
        if (
          typeof parsed === "object" &&
          parsed !== null &&
          "result" in parsed &&
          typeof parsed.result === "string" &&
          !("is_error" in parsed && parsed.is_error === true)
        ) {
          resolve(parsed.result);
          return;
        }
      } catch {
        // Said below.
      }
      reject(
        new Error(
          `claude -p ended ${String(code)}: ${text.slice(0, 400)} ${Buffer.concat(err).toString("utf-8").slice(0, 400)}`
        )
      );
    });
    child.stdin.end(prompt);
    return await promise;
  });

/** About how many tokens `text` is, for the usage the stack meters. */
const tokensOf = (text: string): number => Math.ceil(text.length / 4);

/** Sends a request that isn't a chat on to the provider it was meant for, as it came. */
const passOn = async (
  request: IncomingMessage,
  body: Buffer,
  response: ServerResponse
): Promise<void> => {
  const host = request.headers["x-forwarded-host"];
  if (typeof host !== "string" || host === "") {
    response.writeHead(400).end("No provider host to pass this on to.");
    return;
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (
      value !== undefined &&
      !["host", "x-forwarded-host", "content-length", "connection"].includes(
        name
      )
    ) {
      headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    }
  }
  console.log(
    `[claude-bridge] passed on to ${host}: ${request.method ?? "GET"} ${(request.url ?? "/").split("?")[0] ?? "/"}`
  );
  const answered = await fetch(`https://${host}${request.url ?? "/"}`, {
    method: request.method ?? "GET",
    headers,
    ...(request.method === "GET" || request.method === "HEAD"
      ? {}
      : { body: new Uint8Array(body) }),
  });
  response.writeHead(
    answered.status,
    Object.fromEntries(
      [...answered.headers].filter(
        ([name]) => !["content-encoding", "content-length"].includes(name)
      )
    )
  );
  response.end(Buffer.from(await answered.arrayBuffer()));
};

/** Answers one chat request through `claude -p`, streamed as its API streams. */
const answerChat = async (
  api: Api,
  body: Buffer,
  response: ServerResponse
): Promise<void> => {
  const parsed: unknown = JSON.parse(body.toString("utf-8"));
  const asked = askedOf(
    api,
    typeof parsed === "object" && parsed !== null
      ? Object.fromEntries(Object.entries(parsed))
      : {}
  );
  const prompt = promptOf(asked);
  const text = await claude(asked.system, prompt);
  console.log(
    `[claude-bridge] ${api}: ${String(prompt.length)} characters in, ${String(text.length)} out`
  );
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const part of streamParts(api, {
    text,
    inputTokens: tokensOf(asked.system + prompt),
    outputTokens: tokensOf(text),
  })) {
    response.write(part);
  }
  response.end();
};

const serve = (request: IncomingMessage, response: ServerResponse): void => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
  });
  request.on("end", () => {
    const body = Buffer.concat(chunks);
    const api = apiOf(request.url ?? "/");
    void (async () => {
      try {
        await (api === undefined || request.method !== "POST"
          ? passOn(request, body, response)
          : answerChat(api, body, response));
      } catch (error) {
        console.error("[claude-bridge]", error);
        if (!response.headersSent) {
          response.writeHead(502, { "content-type": "application/json" });
        }
        response.end(
          JSON.stringify({
            error: {
              type: "api_error",
              message: "The local Claude bridge failed.",
            },
          })
        );
      }
    })();
  });
};

createServer(serve).listen(port, "127.0.0.1", () => {
  console.log(
    `[claude-bridge] answering the stack's model calls with claude -p on 127.0.0.1:${String(port)}`
  );
});
