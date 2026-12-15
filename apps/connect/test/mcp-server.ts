/**
 * A stand-in for an MCP server behind a connection, such as a connector
 * made from its URL: the outside system connect calls. It is a real MCP
 * server (the official SDK's, over Streamable HTTP) at its own URL,
 * answering connect's outbound requests, so connect runs unchanged. Tests
 * choose its tools, what they return, and how the network between them
 * fails, and read back which tools actually ran.
 */
import {
  notPerformedMetaKey,
  outcomeUnknownMetaKey,
} from "@grasp-os/runtime/connector";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { afterEach, beforeEach, vi } from "vite-plus/test";
import { z } from "zod";

import { testServerKey } from "./provider-config.ts";

export interface FakeTool {
  name: string;
  /** Declared read-only (`readOnlyHint: true`). */
  readOnly?: boolean;
  /** Declared as the input property naming the resource it acts on. */
  resourceField?: string;
  /** The properties its input schema declares. */
  inputs?: string[];
  /**
   * The input schema it lists, as JSON, in place of the one `inputs`
   * makes; it then takes any input. Changed between requests, it is a
   * server whose tool changed.
   */
  inputSchema?: unknown;
  /**
   * The input schema it lists, as JSON text, for one too deep to be made
   * with `JSON.stringify`; in place of `inputSchema`.
   */
  inputSchemaText?: string;
  /** The output schema it lists, as JSON; by default it lists none. */
  outputSchema?: unknown;
  /** Other names it is listed under too, its own included for a duplicate. */
  alsoListedAs?: string[];
  /** It is listed a second time by its name alone, with no schema. */
  alsoListedBare?: boolean;
  /** What running it with `input` returns. */
  run: (input: Record<string, unknown>) => FakeResult | Promise<FakeResult>;
}

export interface FakeResult {
  output: Record<string, unknown>;
  /** Content blocks to answer with instead of `output`, such as an image. */
  content?: (
    | { type: "image"; data: string; mimeType: string }
    | { type: "text"; text: string }
  )[];
  /** The IDs of the resources it read. */
  provenance?: string[];
  /** It failed, and says so in its result. */
  isError?: boolean;
  /** Its failed result says it did nothing (`notPerformedMetaKey`). */
  notPerformed?: boolean;
  /** Its failed result says its outcome is unknown (`outcomeUnknownMetaKey`). */
  outcomeUnknown?: boolean;
}

/**
 * How the next `tools/call` fares on the way: `ok`; `drop` (it reaches the
 * server and runs, but the answer is lost); `unauthorised` (the server
 * turns it away with a 401 before running it); `rate-limited` (a 429,
 * before running it); `no-method` (a JSON-RPC
 * "method not found", before running it); or `invalid-params` (the tool
 * runs, then the server answers with a JSON-RPC "invalid params" error).
 */
export type Network =
  | "ok"
  | "drop"
  | "unauthorised"
  | "rate-limited"
  | "no-method"
  | "invalid-params";

const rpcError = (body: unknown, code: number): Response =>
  Response.json({
    jsonrpc: "2.0",
    id:
      typeof body === "object" && body !== null && "id" in body
        ? body.id
        : null,
    error: { code, message: "Refused" },
  });

/**
 * The response with `padding` tiny events in front, each in a chunk of its
 * own, as a chatty server streams them. A refusal, which is JSON, goes back
 * as it is.
 */
const padded = (response: Response, padding: number): Response => {
  const { body } = response;
  const isStream =
    response.headers.get("content-type")?.startsWith("text/event-stream") ===
    true;
  if (padding === 0 || body === null || !isStream) {
    return response;
  }
  const encoder = new TextEncoder();
  let sent = 0;
  const reader = body.getReader();
  const stream = new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      if (sent < padding) {
        sent += 1;
        controller.enqueue(encoder.encode(": ping\n\n"));
        return;
      }
      const read: ReadableStreamReadResult<unknown> = await reader.read();
      const bytes = read.done ? undefined : read.value;
      if (bytes instanceof Uint8Array) {
        controller.enqueue(bytes);
      } else {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: response.headers });
};

const isToolList = (body: unknown): boolean =>
  typeof body === "object" &&
  body !== null &&
  "method" in body &&
  body.method === "tools/list";

const listMessageSchema = z.looseObject({
  result: z.looseObject({
    tools: z.array(z.looseObject({ name: z.string() })),
  }),
});

/**
 * A `tools/list` answer (a JSON body) with each tool's schemas as `tools`
 * list them, where they set their own.
 */
const listedAs = async (
  response: Response,
  tools: readonly FakeTool[]
): Promise<Response> => {
  const message = listMessageSchema.parse(await response.json());
  // Schemas given as text go in by a placeholder, once the rest is text.
  const raw = new Map<string, string>();
  const listed = message.result.tools.flatMap((each) => {
    const tool = tools.find(({ name }) => name === each.name);
    let inputSchema: unknown = tool?.inputSchema;
    if (tool?.inputSchemaText !== undefined) {
      inputSchema = `raw-schema-${crypto.randomUUID()}`;
      raw.set(JSON.stringify(inputSchema), tool.inputSchemaText);
    }
    const entry = {
      ...each,
      ...(inputSchema === undefined ? {} : { inputSchema }),
      ...(tool?.outputSchema === undefined
        ? {}
        : { outputSchema: tool.outputSchema }),
    };
    return [
      entry,
      ...(tool?.alsoListedAs ?? []).map((name) => ({ ...entry, name })),
      ...(tool?.alsoListedBare === true ? [{ name: entry.name }] : []),
    ];
  });
  let text = JSON.stringify({
    ...message,
    result: { ...message.result, tools: listed },
  });
  for (const [placeholder, schema] of raw) {
    text = text.replace(placeholder, () => schema);
  }
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.set("content-type", "application/json");
  return new Response(text, { headers });
};

interface Ran {
  tool: string;
  input: Record<string, unknown>;
}

const isToolCall = (body: unknown): boolean =>
  typeof body === "object" &&
  body !== null &&
  "method" in body &&
  body.method === "tools/call";

const serverWith = (tools: readonly FakeTool[], ran: Ran[]): McpServer => {
  const server = new McpServer({ name: "fake", version: "1.0.0" });
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        inputSchema: z.looseObject(
          tool.inputSchema === undefined && tool.inputSchemaText === undefined
            ? Object.fromEntries(
                (tool.inputs ?? []).map((input) => [
                  input,
                  z.string().optional(),
                ])
              )
            : {}
        ),
        annotations: { readOnlyHint: tool.readOnly ?? false },
        _meta:
          tool.resourceField === undefined
            ? undefined
            : { "grasp-os/resource": tool.resourceField },
      },
      async (input: Record<string, unknown>) => {
        ran.push({ tool: tool.name, input });
        const {
          output,
          content,
          provenance,
          isError,
          notPerformed,
          outcomeUnknown,
        } = await tool.run(input);
        return {
          content: content ?? [
            { type: "text" as const, text: JSON.stringify(output) },
          ],
          structuredContent: content === undefined ? output : undefined,
          isError,
          _meta: {
            ...(provenance === undefined
              ? {}
              : { "grasp-os/provenance": provenance }),
            ...(notPerformed === true ? { [notPerformedMetaKey]: true } : {}),
            ...(outcomeUnknown === true
              ? { [outcomeUnknownMetaKey]: true }
              : {}),
          },
        };
      }
    );
  }
  return server;
};

interface ServerOptions {
  /** Answer in event streams instead of JSON bodies. */
  stream?: boolean;
  /** Tiny events to send ahead of each streamed answer. */
  padding?: number;
}

/**
 * An MCP server with `tools`: its state, and how it answers one request.
 * `stream` makes it answer in event streams instead of JSON bodies.
 */
export const mcpServerWith = (
  tools: readonly FakeTool[],
  { stream = false, padding = 0 }: ServerOptions = {}
) => {
  const state: {
    /** Every tool run, in order. */
    ran: Ran[];
    /** Every request connect sent to it. */
    requests: number;
    /** Requests that came without the connection's key. */
    unkeyed: number;
    /** How the next tool call fares; back to `ok` after it. */
    network: Network;
    /**
     * Whether the next `tools/list` is turned away with a 401, as for a
     * key the server refuses; back to `false` after it.
     */
    refuseList: boolean;
    /** Awaited before each `tools/list` is answered: a slow server. */
    listGate: (() => Promise<void>) | undefined;
    /** The `_meta` each tool call came with, in order. */
    callMeta: unknown[];
  } = {
    ran: [],
    requests: 0,
    unkeyed: 0,
    network: "ok",
    refuseList: false,
    listGate: undefined,
    callMeta: [],
  };

  /**
   * What a `tools/list` waits for (`listGate`), and its 401 when it is to
   * be turned away (`refuseList`); undefined for any other request.
   */
  const beforeList = async (body: unknown): Promise<Response | undefined> => {
    if (!isToolList(body)) {
      return undefined;
    }
    await state.listGate?.();
    if (!state.refuseList) {
      return undefined;
    }
    state.refuseList = false;
    return new Response("Unauthorized", { status: 401 });
  };

  const answer = async (request: Request): Promise<Response> => {
    state.requests += 1;
    if (request.headers.get("x-api-key") !== testServerKey) {
      state.unkeyed += 1;
    }
    const body: unknown = await request.clone().json();
    const network = isToolCall(body) ? state.network : "ok";
    if (isToolCall(body)) {
      state.network = "ok";
      const params: unknown =
        typeof body === "object" && body !== null && "params" in body
          ? body.params
          : undefined;
      state.callMeta.push(
        typeof params === "object" && params !== null && "_meta" in params
          ? params._meta
          : undefined
      );
    }
    const listRefused = await beforeList(body);
    if (listRefused !== undefined) {
      return listRefused;
    }
    if (network === "unauthorised") {
      return new Response("Unauthorized", { status: 401 });
    }
    if (network === "rate-limited") {
      return new Response("Too Many Requests", { status: 429 });
    }
    if (network === "no-method") {
      return rpcError(body, -32_601);
    }
    // Stateless, as a server behind a load balancer: one server per request.
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: !stream,
    });
    await serverWith(tools, state.ran).connect(transport);
    const response = await transport.handleRequest(request);
    if (network === "drop") {
      await response.text();
      throw new TypeError("Network connection lost.");
    }
    if (network === "invalid-params") {
      await response.text();
      return rpcError(body, -32_602);
    }
    // A list the server refused (an older server's 400 to a request in a
    // revision it doesn't speak) goes back as it is.
    if (isToolList(body) && !stream && response.ok) {
      return await listedAs(response, tools);
    }
    return padded(response, stream ? padding : 0);
  };

  const reset = (): void => {
    state.ran = [];
    state.requests = 0;
    state.unkeyed = 0;
    state.network = "ok";
    state.refuseList = false;
    state.listGate = undefined;
    state.callMeta = [];
  };

  return { state, answer, reset };
};

/** An MCP server at `url` with `tools`, for each test in the file. */
export const fakeMcpServer = (
  url: string,
  tools: readonly FakeTool[],
  options: ServerOptions = {}
) => {
  const { state, answer, reset } = mcpServerWith(tools, options);
  beforeEach(() => {
    reset();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (request.url !== url) {
        throw new Error(`Unexpected outbound request to ${request.url}`);
      }
      return await answer(request);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  return state;
};
