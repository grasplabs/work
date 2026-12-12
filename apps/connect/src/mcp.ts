import {
  changeMetaKey,
  effectAbsentMetaKey,
  mcpProtocolVersion,
  notPerformedMetaKey,
  outcomeUnknownMetaKey,
  provenanceMetaKey,
  provenanceSchema,
} from "@grasp-os/runtime/connector";
import { isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { z } from "zod";

import { isShallowJson, maxSchemaBytes } from "./served-schemas.ts";

// A minimal Model Context Protocol client over the Streamable HTTP
// transport: `initialize`, `tools/list` and `tools/call`, nothing else.
// Everything a server sends is untrusted: each response is read up to a
// size cap and validated before anything uses it.
//
// It talks through a `fetch` it is given, so any MCP server connect can
// send a Request to fits: a Composio server over the internet, or a native
// connector in its own isolate. One client makes one call: it starts a
// fresh session and leaves nothing behind for the next call to trip over.
// A vendor's server is told when the call is done with its session
// (`close`), after the answer: no session outlives its call there.

/**
 * Largest response connect reads from an MCP server, by default, in bytes;
 * a native connector's may be 16 MiB (`nativeResponseBytes`).
 */
const maxResponseBytes = 1024 * 1024;

/**
 * Largest answer connect reads from a native connector, in bytes: a read
 * of a file or an attachment carries its content, and runtime/connector
 * keeps that to 8 MiB as JSON (4 MiB of file, in base64 or as escaped
 * text; `contentAs`), with room to spare. Connect's build reads a
 * connector's manifest and declaration up to it too: a suite's manifest
 * is larger than a URL connector's.
 */
export const nativeResponseBytes = 16 * 1024 * 1024;

/** How long one call may take, all its MCP requests together. */
export const callTimeoutMs = 30_000;

/**
 * How long the request ending a session may take: it holds up no answer,
 * and a session it doesn't end, its server expires.
 */
export const closeTimeoutMs = 5000;

/** Most `tools/list` pages read while looking for a tool. */
const maxToolPages = 20;

/** Sends one request to the server. */
type McpFetch = (request: Request) => Promise<Response>;

/**
 * A tool, as far as connect decides anything by it: as a native
 * connector's manifest declares it, or as the admin's rule for a Composio
 * tool says (policy.ts). Never as a server declares it.
 */
export interface McpTool {
  name: string;
  /** Only a tool declared read-only is a read; anything else may act. */
  readOnly: boolean;
  /** The input property holding the resource it acts on, if it names one. */
  resourceField: string | undefined;
  /** The properties its input schema declares, if it declares any. */
  inputProperties: readonly string[] | undefined;
  /** It reads, changes or sends email, as a native connector's manifest says (`mail`). */
  mail?: true;
}

/**
 * A tool as a server lists it, as far as connect reads it: its name and
 * the properties its input schema declares. What a server says of its own
 * tools (`readOnlyHint`, a resource `_meta`) isn't read at all: only our
 * own word decides whether a tool is a read, or where its resource is.
 */
export interface McpServerTool extends Pick<
  McpTool,
  "name" | "inputProperties"
> {
  /**
   * Its input schema, which a call of it is read against for what Grasp
   * never does (`isNeverCall`): as listed, `{}` if none is, and undefined
   * if the one listed can't be read (deeper or larger than a served
   * schema, or no object), so every call of it is refused or held.
   */
  inputSchema: Json | undefined;
}

/**
 * A tool as a server lists it, with its schemas as it declares them, for a
 * contract to be made of (composio-contracts.ts): untrusted values, not
 * yet read at all, so nothing here recurses into them however deep they
 * nest.
 */
export interface McpListedTool {
  name: string;
  /** Its input's schema; undefined if it lists none, which MCP requires. */
  inputSchema: unknown;
  /** Its output's schema, if it declares one. */
  outputSchema: unknown;
}

/** What a tool call returned. */
export interface McpToolResult {
  /**
   * Its structured content, or else its text, or else its content blocks
   * as they are, as JSON text.
   */
  output: string;
  provenance: string[];
  /** The tool reported an error instead of a result. */
  isError: boolean;
  /**
   * The tool says it reported an error without doing anything
   * (`notPerformedMetaKey`). Only a server connect trusts is taken at its
   * word on this (policy.ts).
   */
  notPerformed: boolean;
  /**
   * The tool says it can't tell whether its write took effect
   * (`outcomeUnknownMetaKey`). Taken from any server: it can only stop a
   * repeat.
   */
  outcomeUnknown: boolean;
  /**
   * A lookup says the call's effect certainly isn't there
   * (`effectAbsentMetaKey`). Only a native connector is taken at its word
   * on this (call.ts).
   */
  effectAbsent: boolean;
  /**
   * What a successful write says it changed (`changeMetaKey`), as the
   * server sent it, unread: only a native connector's is taken (changes.ts).
   */
  change: unknown;
}

/**
 * A request to the server failed. Whether the server acted on it is never
 * read from how it failed: a dropped connection, an unreadable reply, an
 * HTTP error status (a 401 or 429 a server of its own making may pass on
 * from its provider, after a write) or a JSON-RPC error (a tool may throw
 * one after acting) all leave open whether the call ran. Before a side
 * effect's key is claimed that costs nothing; after it, connect spends the
 * key (call.ts).
 */
export class McpError extends Error {
  /** Whether the server answered, with more than connect reads. */
  readonly answerTooLarge: boolean;
  /**
   * The JSON-RPC error the server refused the request with, as it sent
   * it, unchecked: its code and its `data`, if any.
   */
  readonly refusal: { code: number; data: unknown } | undefined;
  /** The HTTP status the server answered with, when that failed it. */
  readonly status: number | undefined;
  /**
   * Whether the server answered in another protocol version than connect
   * asked in: `changed`, when it no longer speaks the one its
   * connection's tool list was read in; `unsupported`, when it speaks none
   * connect does.
   */
  readonly version: "changed" | "unsupported" | undefined;
  /**
   * Whether nothing of what the request served was sent: the session it
   * needed (the older revisions' handshake) didn't start, so no tool was
   * called.
   */
  readonly unsent: boolean;

  constructor(
    message: string,
    cause?: unknown,
    {
      answerTooLarge = false,
      refusal,
      status,
      version,
      unsent = false,
    }: Partial<
      Pick<
        McpError,
        "answerTooLarge" | "refusal" | "status" | "version" | "unsent"
      >
    > = {}
  ) {
    super(message, { cause });
    this.name = "McpError";
    this.answerTooLarge = answerTooLarge;
    this.refusal = refusal;
    this.status = status;
    this.version = version;
    this.unsent = unsent;
  }
}

/** The server no longer speaks the version its tools were read in. */
const versionChanged = (): McpError =>
  new McpError(
    "The server no longer speaks the version its tools were read in",
    undefined,
    { version: "changed" }
  );

/** The server speaks no protocol version connect does. */
const versionUnsupported = (): McpError =>
  new McpError(
    "The server speaks no protocol version connect does",
    undefined,
    { version: "unsupported" }
  );

/**
 * `error`, a failure to start a session, as one that sent nothing of a
 * call; any other error is its `cause`, as it was thrown (call.ts passes
 * on an error of connect's own).
 */
const unsentOf = (error: unknown): McpError =>
  error instanceof McpError
    ? new McpError(error.message, error.cause, {
        answerTooLarge: error.answerTooLarge,
        refusal: error.refusal,
        status: error.status,
        version: error.version,
        unsent: true,
      })
    : new McpError("The session didn't start", error, { unsent: true });

const rpcResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  result: z.unknown().optional(),
  error: z
    .object({
      code: z.number(),
      message: z.string(),
      data: z.unknown().optional(),
    })
    .optional(),
});
type RpcResponse = z.infer<typeof rpcResponseSchema>;

const initializeResultSchema = z.object({ protocolVersion: z.string().min(1) });

const metaSchema = z.record(z.string(), z.unknown()).optional();

const toolsPageSchema = z.object({
  tools: z.array(
    z.object({
      name: z.string(),
      inputSchema: z
        .looseObject({
          properties: z.record(z.string(), z.unknown()).optional(),
        })
        .optional(),
    })
  ),
  nextCursor: z.string().optional(),
});

/** A page of tools, each read on its own (`listedToolSchema`). */
const listedPageSchema = z.object({
  tools: z.array(z.unknown()),
  nextCursor: z.string().optional(),
});

/**
 * A tool with its schemas, which are taken as they are: read with
 * `z.json()`, a schema nested deep enough would overflow the stack. One
 * without a name is left out of the list, as nothing can call it; one
 * without an input schema stays in it, so a name it shares with another
 * entry is still seen to be listed twice.
 */
const listedToolSchema = z.object({
  name: z.string(),
  inputSchema: z.unknown().optional(),
  outputSchema: z.unknown().optional(),
});

const callResultSchema = z.object({
  content: z.array(z.record(z.string(), z.json())).default([]),
  structuredContent: z.record(z.string(), z.json()).optional(),
  isError: z.boolean().default(false),
  _meta: metaSchema,
});

const reportedProvenanceSchema = provenanceSchema.default([]);

const sseEventEnd = /\r?\n\r?\n/u;
const sseLine = /\r?\n/u;

/**
 * The JSON-RPC response `text` is: one with exactly one of `result` and
 * `error`, and no `method`. A request or notification of the server's
 * (which may carry the same ID as connect's request) is none, so it is
 * never taken for the answer.
 */
const parseMessage = (text: string): RpcResponse | undefined => {
  try {
    const raw: unknown = JSON.parse(text);
    if (
      !isRecord(raw) ||
      Object.hasOwn(raw, "method") ||
      Object.hasOwn(raw, "result") === Object.hasOwn(raw, "error")
    ) {
      return undefined;
    }
    const message = rpcResponseSchema.safeParse(raw);
    return message.success ? message.data : undefined;
  } catch {
    return undefined;
  }
};

/** The JSON-RPC message in one event of a stream, if it carries one. */
const eventMessage = (event: string): RpcResponse | undefined =>
  parseMessage(
    event
      .split(sseLine)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).trimStart())
      .join("\n")
  );

/**
 * Reads an event stream as it arrives, one complete event at a time, and
 * keeps only the incomplete rest: many tiny events cost no more than a few
 * large ones.
 */
const eventReader = (id: number) => {
  let pending = "";
  const take = (): RpcResponse | undefined => {
    for (;;) {
      const end = sseEventEnd.exec(pending);
      if (end === null) {
        return undefined;
      }
      const message = eventMessage(pending.slice(0, end.index));
      pending = pending.slice(end.index + end[0].length);
      if (message?.id === id) {
        return message;
      }
    }
  };
  return {
    add: (text: string): RpcResponse | undefined => {
      pending += text;
      return take();
    },
    /** The stream ended: its last event may lack the closing blank line. */
    end: (): RpcResponse | undefined => {
      const message = eventMessage(pending);
      pending = "";
      return message?.id === id ? message : undefined;
    },
  };
};

/**
 * Reads `response` as text as it arrives, at most `maxBytes`, handing
 * each part to `take` until it gives an answer, and the end once it has
 * all; then stops the rest, which a server may keep open.
 */
const readText = async <T>(
  response: Response,
  maxBytes: number,
  take: (text: string) => T | undefined
): Promise<T | undefined> => {
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- a stream is read in order
      const chunk = await reader?.read();
      if (chunk === undefined || chunk.done) {
        break;
      }
      const bytesRead: unknown = chunk.value;
      if (!(bytesRead instanceof Uint8Array)) {
        throw new McpError("The response isn't a byte stream");
      }
      bytes += bytesRead.byteLength;
      if (bytes > maxBytes) {
        throw new McpError(
          `The response is over ${maxBytes} bytes`,
          undefined,
          {
            answerTooLarge: true,
          }
        );
      }
      const answer = take(decoder.decode(bytesRead, { stream: true }));
      if (answer !== undefined) {
        return answer;
      }
    }
  } finally {
    await reader?.cancel();
  }
  return take(decoder.decode());
};

/**
 * The answer to request `id`: the JSON body, or the first event carrying it
 * in an event stream (which the server may keep open after it). Reads at
 * most `maxBytes`.
 */
const readResponse = async (
  response: Response,
  id: number,
  maxBytes: number
): Promise<RpcResponse | undefined> => {
  const isStream = (response.headers.get("content-type") ?? "").startsWith(
    "text/event-stream"
  );
  const events = eventReader(id);
  const parts: string[] = [];
  const answer = await readText<RpcResponse>(
    response,
    maxBytes,
    isStream
      ? events.add
      : (text) => {
          parts.push(text);
        }
  );
  if (isStream) {
    return answer ?? events.end();
  }
  const message = parseMessage(parts.join(""));
  return message?.id === id ? message : undefined;
};

/**
 * A tool's listed input schema as a call of it is read against: `{}` if
 * none is listed, and undefined if the one listed is deeper or larger
 * than a served schema.
 */
const listedSchemaOf = (inputSchema: unknown): Json | undefined => {
  if (inputSchema === undefined) {
    return {};
  }
  return isShallowJson(inputSchema) &&
    new TextEncoder().encode(JSON.stringify(inputSchema)).byteLength <=
      maxSchemaBytes
    ? inputSchema
    : undefined;
};

const toolOf = (
  tool: z.infer<typeof toolsPageSchema>["tools"][number]
): McpServerTool => {
  const { inputSchema } = tool;
  const properties = inputSchema?.properties;
  return {
    name: tool.name,
    inputProperties:
      properties === undefined ? undefined : Object.keys(properties),
    inputSchema: listedSchemaOf(inputSchema),
  };
};

const resultOf = (result: unknown): McpToolResult => {
  const parsed = callResultSchema.safeParse(result);
  const provenance = reportedProvenanceSchema.safeParse(
    parsed.data?._meta?.[provenanceMetaKey]
  );
  if (!parsed.success || !provenance.success) {
    throw new McpError("The tool's result isn't one connect can read");
  }
  const { structuredContent, content, isError, _meta: meta } = parsed.data;
  const texts = content.map((block) =>
    block.type === "text" && typeof block.text === "string"
      ? block.text
      : undefined
  );
  const text = texts.every((part) => part !== undefined)
    ? texts.join("\n")
    : undefined;
  // Other content (images, resources) goes as the blocks themselves.
  const output = JSON.stringify(structuredContent ?? text ?? content);
  return {
    output,
    provenance: provenance.data,
    isError,
    notPerformed:
      isError &&
      meta?.[notPerformedMetaKey] === true &&
      meta[outcomeUnknownMetaKey] !== true,
    outcomeUnknown: isError && meta?.[outcomeUnknownMetaKey] === true,
    effectAbsent:
      isError &&
      meta?.[effectAbsentMetaKey] === true &&
      meta[outcomeUnknownMetaKey] !== true,
    change: isError ? undefined : meta?.[changeMetaKey],
  };
};

/** The one MCP server a connection's calls go to. */
export interface McpServer {
  /**
   * The tool named exactly `name`, or undefined if the server has none.
   * Throws {@link McpError} if it lists the name more than once.
   */
  tool: (name: string) => Promise<McpServerTool | undefined>;
  /**
   * Every tool the server lists with its schemas, as far as `maxToolPages`
   * goes and at most `maxTools` of them; a tool listed without a name is
   * left out, one without schemas isn't (`listedToolSchema`). Throws
   * {@link McpError} if it didn't answer, lists more than
   * that (half a list would look like all of it), or anything else goes
   * wrong reading the list.
   */
  tools: (maxTools: number) => Promise<McpListedTool[]>;
  /**
   * Calls the tool once, with `meta` as the call's `_meta` when given (an
   * effect key, a lookup: native connectors only). Throws
   * {@link McpError} if it didn't answer.
   */
  call: (
    name: string,
    input: Record<string, Json>,
    meta?: Record<string, Json>
  ) => Promise<McpToolResult>;
}

/** An MCP server that also takes a native connector's own methods. */
export interface NativeMcpServer extends McpServer {
  /**
   * Sends one request of any method, after the handshake: a native
   * connector's own (a sync page, `syncMethod`), or MCP's for a server
   * that speaks only older revisions (`modernMcpServer`). Its result,
   * unchecked. Throws {@link McpError} if it didn't answer.
   */
  send: (method: string, params: Record<string, Json>) => Promise<unknown>;
  /**
   * Ends the session the server gave, if it gave one, once nothing more
   * is sent in it, unless a tool call in it went unanswered. Never throws.
   */
  close: () => Promise<void>;
}

/** `response`'s body as text, read up to `maxBytes`. */
const cappedText = async (
  response: Response,
  maxBytes: number
): Promise<string> => {
  const parts: string[] = [];
  await readText<never>(response, maxBytes, (text) => {
    parts.push(text);
  });
  return parts.join("");
};

/** A header value as it is, when it is plain visible ASCII. */
const plainHeaderValue =
  /^[\u0021-\u007E](?:[\u0020-\u007E]*[\u0021-\u007E])?$/u;

/** What a Base64 header value looks like (`=?base64?…?=`). */
const base64Sentinel = /^=\?base64\?.*\?=$/u;

/**
 * `value` as an MCP request header carries it: as it is when it is plain
 * visible ASCII, otherwise as UTF-8 in Base64 between the spec's markers,
 * so no value of a server's or a person's can add or end a header.
 */
export const mcpHeaderValue = (value: string): string => {
  if (plainHeaderValue.test(value) && !base64Sentinel.test(value)) {
    return value;
  }
  let binary = "";
  for (const byte of new TextEncoder().encode(value)) {
    binary += String.fromCodePoint(byte);
  }
  return `=?base64?${btoa(binary)}?=`;
};

/** A session ID as the specification has it: visible ASCII alone. */
const sessionIdValue = /^[!-~]+$/u;

/**
 * The session `header` names, as `Mcp-Session-Id` carries it; none for
 * no header, or one that isn't an ID (empty, a space, beyond ASCII), so
 * nothing but a well-formed ID is sent back.
 */
const sessionIdOf = (header: string | null): string | null =>
  header !== null && sessionIdValue.test(header) ? header : null;

/** What a call past its deadline fails with, as an aborted fetch does. */
const tookTooLong = (): DOMException =>
  new DOMException("The call took too long", "TimeoutError");

/**
 * How a client's handshake goes: the version it `offers`, what it does
 * with the version the server answers in (`take` throws to refuse it),
 * what it throws, if anything of its own, when the server refuses
 * `initialize` (a 400, a 404 saying it knows no such method, or a
 * JSON-RPC error), and whether each request `names` its method and tool
 * in headers, as a connection's gate reads them (mcp-connectors.ts).
 */
interface Handshake {
  offers: string;
  take: (answered: string) => void;
  refused?: () => Error;
  names: boolean;
}

/**
 * A native connector's or Composio's handshake: 2025-06-18, whatever the
 * server answers, with no header but the protocol's own.
 */
const nativeHandshake: Handshake = {
  offers: mcpProtocolVersion,
  take: () => {
    // The version it answers in is the one its requests say they speak.
  },
  names: false,
};

/** JSON-RPC's code for a method the server doesn't know. */
const methodNotFoundCode = -32_601;

/**
 * A client for the MCP server at `endpoint`, reached through `send`,
 * reading responses of up to `maxBytes`, for at most `timeoutMs` in all,
 * beginning with `handshake`.
 */
export const mcpServer = (
  endpoint: string,
  send: McpFetch,
  maxBytes: number = maxResponseBytes,
  timeoutMs: number = callTimeoutMs,
  handshake: Handshake = nativeHandshake
): NativeMcpServer => {
  let nextId = 1;
  let sessionId: string | null = null;
  // Whether a `tools/call` went out and got no answer: neither its
  // JSON-RPC answer nor a 4xx refusing it (it timed out, its connection
  // dropped, its answer was cut off or too large to read, or a 5xx came
  // back, which a proxy in front of the server may send while the tool
  // still runs behind it).
  let callUnanswered = false;
  // The version agreed, which every request after `initialize` names in
  // its header (basic/transports, "Protocol Version Header", 2025-06-18
  // and 2025-11-25): `initialize` proposes one in its body alone, so a
  // server that checks the header on every request still takes it.
  let version: string | undefined;
  let session: Promise<void> | undefined;
  // One deadline for the whole call, however many requests it takes, each
  // answer's last byte included; a timer per request rather than
  // `AbortSignal.timeout`, so it ends with the request it belongs to, and a
  // test's fake timers drive it as they drive the clock.
  const endsAt = Date.now() + timeoutMs;

  /**
   * `exchange`, aborted through the signal it is given at the deadline;
   * never begun once the deadline has passed, so nothing is sent then.
   */
  const beforeDeadline = async <T>(
    exchange: (signal: AbortSignal) => Promise<T>
  ): Promise<T> => {
    const left = endsAt - Date.now();
    if (left <= 0) {
      throw tookTooLong();
    }
    const timeout = new AbortController();
    const timer = setTimeout(() => {
      timeout.abort(tookTooLong());
    }, left);
    try {
      return await exchange(timeout.signal);
    } finally {
      clearTimeout(timer);
    }
  };

  const post = async (
    body: { jsonrpc: "2.0"; id?: number; method: string; params?: object },
    signal: AbortSignal
  ): Promise<Response> => {
    const headers = new Headers({
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    });
    if (version !== undefined) {
      headers.set("mcp-protocol-version", version);
    }
    if (handshake.names) {
      // Its method and tool where 2026-07-28 has them, which an older
      // server ignores: what a connection's gate reads (mcp-connectors.ts).
      headers.set("mcp-method", body.method);
      const name =
        body.params !== undefined && "name" in body.params
          ? body.params.name
          : undefined;
      if (typeof name === "string") {
        headers.set("mcp-name", mcpHeaderValue(name));
      }
    }
    if (sessionId !== null) {
      headers.set("mcp-session-id", sessionId);
    }
    const response = await send(
      new Request(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        // A redirect could carry the request somewhere else: never follow.
        redirect: "manual",
        signal,
      })
    );
    if (!response.ok) {
      const { status } = response;
      // A 2026-07-28 server knows no `initialize`, and says so with a 404
      // and JSON-RPC's unknown method (basic/transports): read up to the
      // cap, as every answer is.
      const unknown =
        status === 404 && body.method === "initialize"
          ? parseMessage(await cappedText(response, maxBytes))?.error
          : undefined;
      if (!response.bodyUsed) {
        await response.body?.cancel();
      }
      throw new McpError(`The server answered ${status}`, undefined, {
        status,
        refusal:
          unknown?.code === methodNotFoundCode
            ? { code: unknown.code, data: unknown.data }
            : undefined,
      });
    }
    return response;
  };

  const request = async (method: string, params: object): Promise<unknown> => {
    const id = nextId;
    nextId += 1;
    let message: RpcResponse | undefined;
    try {
      message = await beforeDeadline(async (signal) => {
        const response = await post(
          { jsonrpc: "2.0", id, method, params },
          signal
        );
        if (method === "initialize") {
          sessionId = sessionIdOf(response.headers.get("mcp-session-id"));
        }
        return await readResponse(response, id, maxBytes);
      });
    } catch (error) {
      if (
        method === "tools/call" &&
        !(
          error instanceof McpError &&
          error.status !== undefined &&
          error.status >= 400 &&
          error.status < 500
        )
      ) {
        callUnanswered = true;
      }
      // A connection that failed or timed out may have delivered the request.
      throw error instanceof McpError
        ? error
        : new McpError(`${method} failed`, error);
    }
    if (message === undefined) {
      callUnanswered ||= method === "tools/call";
      throw new McpError(`No readable answer to ${method}`);
    }
    if (message.error !== undefined) {
      const { code, data } = message.error;
      throw new McpError(`The server refused ${method} (${code})`, undefined, {
        refusal: { code, data },
      });
    }
    return message.result;
  };

  const startSession = async (): Promise<void> => {
    let answer: unknown;
    try {
      answer = await request("initialize", {
        protocolVersion: handshake.offers,
        capabilities: {},
        clientInfo: { name: "grasp-os-connect", version: "1.0.0" },
      });
    } catch (error) {
      const refused =
        error instanceof McpError &&
        (error.refusal !== undefined || error.status === 400);
      throw refused ? (handshake.refused?.() ?? error) : error;
    }
    const initialized = initializeResultSchema.safeParse(answer);
    if (!initialized.success) {
      throw new McpError("The server didn't initialize");
    }
    // The version the server answered is the session's, the one requests
    // after `initialize` name ("the one negotiated during
    // initialization", basic/transports, "Protocol Version Header"),
    // whatever the caller makes of it: a session it refuses is still
    // ended in it (`close`), though nothing else goes in it.
    version = initialized.data.protocolVersion;
    handshake.take(initialized.data.protocolVersion);
    try {
      await beforeDeadline(async (signal) => {
        const notified = await post(
          { jsonrpc: "2.0", method: "notifications/initialized" },
          signal
        );
        await notified.body?.cancel();
      });
    } catch (error) {
      throw error instanceof McpError
        ? error
        : new McpError("notifications/initialized failed", error);
    }
  };

  /** The session; however starting it fails, it sent no tool call. */
  const start = async (): Promise<void> => {
    try {
      await startSession();
    } catch (error) {
      throw unsentOf(error);
    }
  };

  const started = async (): Promise<void> => {
    session ??= start();
    await session;
  };

  return {
    tool: async (name) => {
      await started();
      let found: McpServerTool | undefined;
      let cursor: string | undefined;
      let pages = 0;
      // The whole list is read: a name listed twice is ambiguous, so which
      // of the two a call would reach is unknown, and it reaches neither
      // (as no contract serves it; composio-contracts.ts).
      do {
        const tools = toolsPageSchema.safeParse(
          // oxlint-disable-next-line no-await-in-loop -- pages come one after another
          await request("tools/list", cursor === undefined ? {} : { cursor })
        );
        if (!tools.success) {
          throw new McpError("The server's tool list isn't readable");
        }
        // Names match exactly: no case folding, no normalising.
        for (const tool of tools.data.tools) {
          if (tool.name === name) {
            if (found !== undefined) {
              throw new McpError(`The server lists ${name} more than once`);
            }
            found = toolOf(tool);
          }
        }
        cursor = tools.data.nextCursor;
        pages += 1;
      } while (cursor !== undefined && pages < maxToolPages);
      return found;
    },
    tools: async (maxTools) => {
      try {
        await started();
        const listed: McpListedTool[] = [];
        let count = 0;
        let cursor: string | undefined;
        for (let page = 0; page < maxToolPages; page += 1) {
          const tools = listedPageSchema.safeParse(
            // oxlint-disable-next-line no-await-in-loop -- pages come one after another
            await request("tools/list", cursor === undefined ? {} : { cursor })
          );
          if (!tools.success) {
            throw new McpError("The server's tool list isn't readable");
          }
          count += tools.data.tools.length;
          if (count > maxTools) {
            throw new McpError(
              "The server lists more tools than connect reads"
            );
          }
          for (const item of tools.data.tools) {
            const tool = listedToolSchema.safeParse(item);
            if (tool.success) {
              const { name, inputSchema, outputSchema } = tool.data;
              listed.push({ name, inputSchema, outputSchema });
            }
          }
          cursor = tools.data.nextCursor;
          if (cursor === undefined) {
            return listed;
          }
        }
        throw new McpError("The server lists more pages than connect reads");
      } catch (error) {
        // Whatever a crafted list makes go wrong is the server's failure,
        // never an unexpected one of connect's.
        throw error instanceof McpError
          ? error
          : new McpError("The server's tool list isn't readable", error);
      }
    },
    call: async (name, input, meta) => {
      await started();
      return resultOf(
        await request("tools/call", {
          name,
          arguments: input,
          ...(meta === undefined ? {} : { _meta: meta }),
        })
      );
    },
    send: async (method, params) => {
      await started();
      return await request(method, params);
    },
    close: async () => {
      // A client that no longer needs its session sends a DELETE to the
      // MCP endpoint with its ID (basic/transports, "Session Management",
      // 2025-03-26 to 2025-11-25), and the version agreed, as every
      // request after `initialize` names it. Ended once its tool call, if
      // it made one, was answered (a result, a JSON-RPC error, a 4xx);
      // after a list, whatever became of it: a read has nothing to cut.
      // Never after a tool call that got no answer (`callUnanswered`; a
      // 5xx counts as none, as a proxy may send one while the tool runs):
      // the server may still be running it, a dropped connection isn't
      // the client cancelling (basic/transports, 2025-06-18 and
      // 2025-11-25), and a server that ends a session's work with it could
      // stop a write halfway. Sent once, never again, however it ends (a
      // 405, the server not ending sessions on a client's word; a 404, the
      // session gone already; any other answer, a timeout or a dropped
      // connection): a session not ended here, its server expires.
      const id = sessionId;
      if (id === null || callUnanswered) {
        return;
      }
      sessionId = null;
      const timeout = new AbortController();
      const timer = setTimeout(() => {
        timeout.abort(tookTooLong());
      }, closeTimeoutMs);
      try {
        const headers = new Headers({ "mcp-session-id": id });
        if (version !== undefined) {
          headers.set("mcp-protocol-version", version);
        }
        const response = await send(
          new Request(endpoint, {
            method: "DELETE",
            headers,
            redirect: "manual",
            signal: timeout.signal,
          })
        );
        await response.body?.cancel();
      } catch {
        // Nothing to do: the server expires the session.
      } finally {
        clearTimeout(timer);
      }
    },
  };
};

// The client of the one connection kind (GRA-1375): MCP 2026-07-28, which
// a connector made from a server's URL speaks. Stateless: no `initialize`
// and no session; each request says its protocol version, who sends it
// and what it can do in its `_meta`, and its method and tool in the
// `Mcp-Method` and `Mcp-Name` headers. Answers are read as the client
// above reads them: capped, and validated before anything uses them.
// Native connectors and Composio keep the 2025-06-18 handshake above until
// they move onto this kind (GRA-1374) or go (GRA-2329).
//
// A server that speaks only older revisions, which begin with that
// handshake, is spoken to through the client above, once its answer to a
// 2026-07-28 request says so as the specification defines it
// (`versionAnswer`). The request goes through the same `send` (so the
// same gate, URL and credential), within the same deadline, read up to the
// same cap, and its result is read as the newest's is: only how it is
// framed changes. Which version a server speaks is found out reading its
// tool list, and kept with the list (mcp-connectors.ts); a call speaks
// that version alone, and never falls back to another by itself: a call
// whose server no longer speaks it is refused (`McpError.version`), so the
// list is read again, and what it offers checked again, in the version
// the server speaks now.

/** The protocol version connectors made from a URL speak. */
export const modernProtocolVersion = "2026-07-28";

/** Who connect says it is on each request. */
const clientMeta = {
  "io.modelcontextprotocol/protocolVersion": modernProtocolVersion,
  "io.modelcontextprotocol/clientInfo": {
    name: "grasp-os-connect",
    version: "1.0.0",
  },
  "io.modelcontextprotocol/clientCapabilities": {},
};

/**
 * Request `id` of `method` to the server at `endpoint`, as connect sends
 * every 2026-07-28 request, the probe before sign-in (mcp-discovery.ts)
 * included: its version, method and tool in its headers as in its body,
 * and who sends it and what it can do in its `_meta`, which the
 * specification requires of each request. `headers` (a call's
 * `Mcp-Param-*`) go along. It never follows a redirect, which could carry
 * it somewhere else.
 */
export const modernRequest = (
  endpoint: string,
  { id, method, params }: { id: number; method: string; params: object },
  signal: AbortSignal,
  headers: Readonly<Record<string, string>> = {}
): Request => {
  const sent = new Headers(headers);
  sent.set("content-type", "application/json");
  sent.set("accept", "application/json, text/event-stream");
  sent.set("mcp-protocol-version", modernProtocolVersion);
  sent.set("mcp-method", method);
  if ("name" in params && typeof params.name === "string") {
    sent.set("mcp-name", mcpHeaderValue(params.name));
  }
  return new Request(endpoint, {
    method: "POST",
    headers: sent,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: { ...params, _meta: clientMeta },
    }),
    redirect: "manual",
    signal,
  });
};

/** A tool as a modern server lists it: nothing in it read yet. */
export interface ListedServerTool {
  name: string;
  description: unknown;
  inputSchema: unknown;
  outputSchema: unknown;
  annotations: unknown;
}

/** One page of `tools/list`, each tool read on its own. */
const modernPageSchema = z.object({
  tools: z.array(z.unknown()),
  nextCursor: z.string().optional(),
  ttlMs: z.number().int().nonnegative().optional(),
});

/** A listed tool's shape; one without a name is left out. */
const listedServerToolSchema = z.object({
  name: z.string(),
  description: z.unknown().optional(),
  inputSchema: z.unknown().optional(),
  outputSchema: z.unknown().optional(),
  annotations: z.unknown().optional(),
});

/** The requests of the older revisions' handshake, which run no tool. */
export const handshakeMethods: ReadonlySet<string> = new Set([
  "initialize",
  "notifications/initialized",
]);

/**
 * The unsupported-version error's code (2026-07-28, basic/versioning),
 * and the codes the revision keeps for its own errors, which no one else
 * may send (basic, "Error Codes").
 */
const unsupportedVersionCode = -32_022;
const modernErrorCodes = { lowest: -32_099, highest: -32_020 };

const unsupportedVersionSchema = z.object({ supported: z.array(z.string()) });

/** The newest older revision, which the handshake offers. */
const newestOlderVersion = "2025-11-25";

/**
 * The older revisions connect speaks through the handshake: those of the
 * Streamable HTTP transport, whose `tools/list` and `tools/call` connect
 * reads alike.
 */
const olderProtocolVersions: ReadonlySet<string> = new Set([
  newestOlderVersion,
  "2025-06-18",
  "2025-03-26",
]);

/**
 * What `response`, a 2026-07-28 request's answer, says of the versions
 * its server speaks, as Streamable HTTP's "Backward Compatibility"
 * defines it. `older`: a 400 whose body, read up to the cap, is no error
 * of 2026-07-28's own (a code from -32020 to -32099), or is the
 * unsupported-version error naming one of `olderProtocolVersions` as
 * supported and not 2026-07-28. `unsupported`: that error naming neither.
 * Nothing for any other answer, a timeout or a dropped connection.
 */
const versionAnswer = async (
  response: Response
): Promise<"older" | "unsupported" | undefined> => {
  if (response.status !== 400) {
    return undefined;
  }
  const error = parseMessage(
    await cappedText(response, maxResponseBytes)
  )?.error;
  if (
    error === undefined ||
    error.code < modernErrorCodes.lowest ||
    error.code > modernErrorCodes.highest
  ) {
    return "older";
  }
  const refused = unsupportedVersionSchema.safeParse(error.data);
  if (
    error.code !== unsupportedVersionCode ||
    !refused.success ||
    refused.data.supported.includes(modernProtocolVersion)
  ) {
    return undefined;
  }
  return refused.data.supported.some((supported) =>
    olderProtocolVersions.has(supported)
  )
    ? "older"
    : "unsupported";
};

/** A result says it is complete, or says nothing (2026-07-28 requires it). */
const completeResultSchema = z.object({
  resultType: z.literal("complete").optional(),
});

/** A modern MCP server: its tools, and calls of them. */
export interface ModernMcpServer {
  /**
   * Every tool the server lists, up to `maxTools` over `maxToolPages`
   * pages, how long its first page says the list stays fresh, and the
   * protocol version it was read in. Throws {@link McpError}, with its
   * `version`, when the server speaks no version connect does; without,
   * when it lists more, or anything else goes wrong reading.
   */
  list: (maxTools: number) => Promise<{
    tools: ListedServerTool[];
    ttlMs: number | undefined;
    speaks: string;
  }>;
  /**
   * Calls the tool once, with `headers` (its `Mcp-Param-*` headers) on
   * the request. A result that isn't complete (a server asking for more
   * input, which connect doesn't give) throws {@link McpError}, as does
   * anything else that goes wrong.
   */
  call: (
    name: string,
    input: Record<string, Json>,
    headers: Readonly<Record<string, string>>
  ) => Promise<McpToolResult>;
  /**
   * Ends the session of the older revisions' handshake, if the server
   * gave one and no tool call in it went unanswered (`mcpServer`'s
   * `close`): called once the client's last request settled. Never
   * throws, and holds up nothing, so it is never awaited before an
   * answer. A 2026-07-28 server keeps no session.
   */
  close: () => Promise<void>;
}

/** `result` of `method`, as long as it is complete. */
const completed = (method: string, result: unknown): unknown => {
  if (!completeResultSchema.safeParse(result).success) {
    throw new McpError(`The server didn't complete ${method}`);
  }
  return result;
};

/**
 * A client for the server at `endpoint`, reached through `send`, with one
 * deadline for everything it sends. It speaks the protocol version
 * `speaks` alone, the one a connection's tool list was read in, and
 * throws {@link McpError} with `version` `changed` when it no longer
 * does: `unsent`, when the server refuses that version's handshake or
 * answers it in another; as the request's answer, which may have run it,
 * when a 2026-07-28 request is answered that the server speaks only older
 * revisions. Without `speaks` it asks in 2026-07-28, and reads a list in
 * the newest older version the server speaks once it says it speaks only
 * those; a call it never sends again in another version.
 */
export const modernMcpServer = (
  endpoint: string,
  send: McpFetch,
  speaks?: string
): ModernMcpServer => {
  let nextId = 1;
  // One limit for everything this client sends, each answer's last byte
  // included; a timer rather than `AbortSignal.timeout`, so it ends with
  // the request it belongs to.
  const endsAt = Date.now() + callTimeoutMs;
  /** The version its requests speak, and its answers come in. */
  let speaking = speaks ?? modernProtocolVersion;
  /** The handshake client, once the server speaks only older revisions. */
  let older: NativeMcpServer | undefined;
  const handshake: Handshake =
    speaks === undefined
      ? {
          offers: newestOlderVersion,
          take: (answered) => {
            if (!olderProtocolVersions.has(answered)) {
              throw versionUnsupported();
            }
            speaking = answered;
          },
          names: true,
        }
      : {
          offers: speaks,
          take: (answered) => {
            if (answered !== speaks) {
              throw versionChanged();
            }
          },
          refused: versionChanged,
          names: true,
        };

  /** `method` through the handshake client, within what is left of the deadline. */
  const throughHandshake = async (
    method: string,
    params: Record<string, Json>
  ): Promise<unknown> => {
    older ??= mcpServer(
      endpoint,
      send,
      maxResponseBytes,
      endsAt - Date.now(),
      handshake
    );
    return completed(method, await older.send(method, params));
  };

  const request = async (
    method: string,
    params: Record<string, Json>,
    headers: Readonly<Record<string, string>> = {}
  ): Promise<unknown> => {
    if (older !== undefined || speaking !== modernProtocolVersion) {
      return await throughHandshake(method, params);
    }
    const id = nextId;
    nextId += 1;
    let message: RpcResponse | undefined;
    let onlyOlder = false;
    const timeout = new AbortController();
    const timer = setTimeout(
      () => {
        timeout.abort(
          new DOMException("The call took too long", "TimeoutError")
        );
      },
      Math.max(0, endsAt - Date.now())
    );
    try {
      const response = await send(
        modernRequest(endpoint, { id, method, params }, timeout.signal, headers)
      );
      const answer = await versionAnswer(response);
      if (
        answer !== undefined &&
        (speaks !== undefined || method !== "tools/list")
      ) {
        // Asked in the version its tools were read in, which it no longer
        // speaks: never asked again in another. Only a list is read in
        // whichever version the server speaks; a call, whose tool was
        // checked as read in one, never goes again in another.
        throw versionChanged();
      }
      if (answer === "unsupported") {
        throw versionUnsupported();
      }
      onlyOlder = answer === "older";
      if (!onlyOlder && !response.ok) {
        // A 400's body was read already, to see whether it says that.
        if (!response.bodyUsed) {
          await response.body?.cancel();
        }
        throw new McpError(`The server answered ${response.status}`);
      }
      message = onlyOlder
        ? undefined
        : await readResponse(response, id, maxResponseBytes);
    } catch (error) {
      // A connection that failed or timed out may have delivered the request.
      throw error instanceof McpError
        ? error
        : new McpError(`${method} failed`, error);
    } finally {
      clearTimeout(timer);
    }
    if (onlyOlder) {
      // A 400 refused the request unrun; it goes again, as the handshake's.
      return await throughHandshake(method, params);
    }
    if (message === undefined) {
      throw new McpError(`No readable answer to ${method}`);
    }
    if (message.error !== undefined) {
      throw new McpError(
        `The server refused ${method} (${message.error.code})`
      );
    }
    return completed(method, message.result);
  };

  return {
    list: async (maxTools) => {
      try {
        const tools: ListedServerTool[] = [];
        let ttlMs: number | undefined;
        let cursor: string | undefined;
        for (let page = 0; page < maxToolPages; page += 1) {
          const read = modernPageSchema.safeParse(
            // oxlint-disable-next-line no-await-in-loop -- pages come one after another
            await request("tools/list", cursor === undefined ? {} : { cursor })
          );
          if (!read.success) {
            throw new McpError("The server's tool list isn't readable");
          }
          ttlMs = page === 0 ? read.data.ttlMs : ttlMs;
          if (tools.length + read.data.tools.length > maxTools) {
            throw new McpError(
              "The server lists more tools than connect reads"
            );
          }
          for (const item of read.data.tools) {
            const tool = listedServerToolSchema.safeParse(item);
            if (tool.success) {
              const {
                name,
                description,
                inputSchema,
                outputSchema,
                annotations,
              } = tool.data;
              tools.push({
                name,
                description,
                inputSchema,
                outputSchema,
                annotations,
              });
            }
          }
          cursor = read.data.nextCursor;
          if (cursor === undefined) {
            return { tools, ttlMs, speaks: speaking };
          }
        }
        throw new McpError("The server lists more pages than connect reads");
      } catch (error) {
        // Whatever a crafted list makes go wrong is the server's failure,
        // never an unexpected one of connect's.
        throw error instanceof McpError
          ? error
          : new McpError("The server's tool list isn't readable", error);
      }
    },
    call: async (name, input, headers) =>
      resultOf(
        await request("tools/call", { name, arguments: input }, headers)
      ),
    close: async () => {
      await older?.close();
    },
  };
};
