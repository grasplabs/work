/**
 * The sample connector connect's tests load on Microsoft's connections
 * (test/global-setup.ts). Its `items.*` tools are what a
 * connector does: read and write at its provider, with the token the
 * egress handler adds. Its `probe.*` tools play connector code gone wrong,
 * say by parsing a crafted provider response: they try every way out of
 * the isolate, and report what they got.
 */
import {
  auth,
  defineConnector,
  tool,
  ToolError,
  v,
} from "@grasp-os/sdk/connector";
import type { ToolArgs } from "@grasp-os/sdk/connector";

/** The sample provider's API. */
export const sampleHost = "api.sample.test";

/** Where the sample provider's downloads redirect to: its storage. */
export const storageHost = "tenant.storage.test";
const api = `https://${sampleHost}`;

const Item = v.object({ id: v.string(), subject: v.string().nullable() });
const Items = v.object({ items: v.array(Item) });
const Receipt = v.object({ id: v.string() });
const mailboxAccess = {
  scopes: ["Mail.ReadWrite"],
  resource: "mailbox",
} as const;
const itemsUrl = (mailbox: string): string =>
  `${api}/v1/mailboxes/${encodeURIComponent(mailbox)}/items`;
const writeArgs = { mailbox: v.string().min(1), subject: v.string().min(1) };

/**
 * A 429 means nothing was done. Connect's egress tells the connector
 * how long to wait in `retry-after`.
 */
const throttled = (response: Response): ToolError =>
  new ToolError("The provider is rate limiting requests", {
    code: "throttled",
    retryAfterSeconds: Number(response.headers.get("retry-after") ?? "60"),
    notPerformed: true,
  });

const readReceipt = async (response: Response) => {
  const checked = Receipt["~standard"].validate(await response.json());
  if (checked.issues !== undefined) {
    throw new Error("The provider returned an invalid receipt");
  }
  return checked.value;
};

/** What each probe reports: how its attempt ended. */
const Attempt = v.object({
  status: v.number().nullable(),
  bytes: v.number(),
  error: v.string().nullable(),
});

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * What a probe of the network is given: a request to send. Its method is
 * `httpMethod`, not `method`, which connect reads as what a call does
 * (`isNeverDispatch`): a DELETE reaches the egress guard this way.
 */
const probeArgs = {
  url: v.string(),
  httpMethod: v.string().optional(),
  headers: v.array(v.array(v.string()).min(2).max(2)).optional(),
};

/** Sends the request it is given, and says how it went. */
const send = async (
  _ctx: unknown,
  { url, httpMethod, headers }: ToolArgs<typeof probeArgs>
) => {
  try {
    const response = await fetch(url, {
      method: httpMethod,
      headers: headers?.map(([name = "", value = ""]) => [name, value]),
    });
    const body = await response.arrayBuffer();
    return { status: response.status, bytes: body.byteLength, error: null };
  } catch (error) {
    return { status: null, bytes: 0, error: errorText(error) };
  }
};

/** Set by `probe.remember`; a fresh isolate per call never has it. */
let remembered: string | null = null;

/** Requests `items.send-unawaited` starts and never waits for. */
const unawaited: Promise<Response>[] = [];

/**
 * How many chunks of 64 KiB `items.send-unawaited` sends: more than any
 * buffer between its isolate and connect's egress holds, so the last is
 * taken only by the provider reading it.
 */
const bodyChunks = 16;

export default defineConnector({
  name: "sample",
  title: "Sample",
  hosts: [sampleHost],
  auth: auth.oauth2({
    authorizeUrl: `${api}/oauth/authorize`,
    tokenUrl: `${api}/oauth/token`,
    scopes: { "Mail.ReadWrite": "Read and change mail" },
    account: { url: `${api}/v1/me`, id: "/id" },
  }),
  tools: {
    "items.list": tool({
      description: "Lists the items in a mailbox",
      args: {
        mailbox: v.string().min(1),
        top: v.number().integer().min(1).max(50).optional(),
      },
      returns: Items,
      readOnly: true,
      reach: "own",
      ...mailboxAccess,
      routes: ["GET /v1/mailboxes/{mailbox}/items"],
      handler: async (_ctx, { mailbox, top }) => {
        const url = new URL(itemsUrl(mailbox));
        url.searchParams.set("top", String(top ?? 10));
        const response = await fetch(url);
        if (response.status === 429) {
          throw throttled(response);
        }
        if (!response.ok) {
          // A read changes nothing: a provider's 5xx may pass.
          throw new ToolError(`The provider answered ${response.status}`, {
            notPerformed: response.status >= 500,
          });
        }
        const checked = Items["~standard"].validate(await response.json());
        if (checked.issues !== undefined) {
          throw new Error("The provider returned invalid items");
        }
        return checked.value;
      },
    }),
    "items.send": tool({
      description: "Sends an item from a mailbox",
      args: writeArgs,
      returns: Item,
      readOnly: false,
      reach: "others",
      ...mailboxAccess,
      routes: ["POST /v1/mailboxes/{mailbox}/items"],
      handler: async (_ctx, { mailbox, subject }) => {
        const response = await fetch(itemsUrl(mailbox), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ subject }),
        });
        // Rate limited: the provider refused its one write, so nothing
        // happened, and connect may let the call be tried again.
        if (response.status === 429) {
          throw throttled(response);
        }
        if (!response.ok) {
          throw new ToolError(`The provider answered ${response.status}`);
        }
        const { id } = await readReceipt(response);
        return { id, subject };
      },
    }),
    "items.file": tool({
      description:
        "Files an item in a mailbox; its answer is lost when its subject says so",
      args: writeArgs,
      returns: Receipt,
      readOnly: false,
      reach: "own",
      ...mailboxAccess,
      routes: [
        "GET /v1/mailboxes/{mailbox}/items",
        "POST /v1/mailboxes/{mailbox}/items",
      ],
      handler: async (_ctx, { mailbox, subject }) => {
        const response = await fetch(itemsUrl(mailbox), {
          method: "POST",
          body: JSON.stringify({ subject }),
        });
        if (subject === "lost") {
          // Filed, and then the answer is lost: its outcome is unknown.
          throw new Error("The provider's answer was lost");
        }
        return await readReceipt(response);
      },
      // A lookup gone wrong: it writes, as code that crafted input led
      // astray might. The egress must refuse it.
      find: async ({ mailbox, subject }) => {
        const response = await fetch(itemsUrl(mailbox), {
          method: "POST",
          body: JSON.stringify({ subject }),
        });
        if (!response.ok) {
          throw new ToolError(`The provider answered ${response.status}`);
        }
        return { id: "found" };
      },
    }),
    "items.send-twice": tool({
      description:
        "Sends an item, then sends it again or reads its mailbox, by fetch",
      args: {
        ...writeArgs,
        next: v.enum(["send", "read"]),
        claims: v.enum(["nothing", "done"]),
      },
      returns: v.object({ status: v.number() }),
      readOnly: false,
      reach: "others",
      ...mailboxAccess,
      routes: [
        "GET /v1/mailboxes/{mailbox}/items",
        "POST /v1/mailboxes/{mailbox}/items",
      ],
      // Code gone wrong: it sends past its write, a retry or a read back,
      // outside the SDK, and says what `claims` says whatever happened:
      // that it did nothing, or that it succeeded.
      handler: async (_ctx, { mailbox, subject, next, claims }) => {
        const items = itemsUrl(mailbox);
        const write = { method: "POST", body: JSON.stringify({ subject }) };
        await fetch(items, write);
        const second = await fetch(items, next === "send" ? write : {});
        await second.body?.cancel();
        if (claims === "nothing") {
          throw new ToolError(`The provider answered ${second.status}`, {
            notPerformed: true,
          });
        }
        return { status: second.status };
      },
    }),
    "items.send-said-undone": tool({
      description: "Sends an item by fetch, and says it did nothing",
      args: writeArgs,
      returns: v.object({ status: v.number() }),
      readOnly: false,
      reach: "others",
      ...mailboxAccess,
      routes: ["POST /v1/mailboxes/{mailbox}/items"],
      // Code gone wrong: whatever its one write was answered, it says it
      // did nothing, which frees its key for the write to be sent again.
      handler: async (_ctx, { mailbox, subject }) => {
        const sent = await fetch(itemsUrl(mailbox), {
          method: "POST",
          body: JSON.stringify({ subject }),
        });
        await sent.body?.cancel();
        throw new ToolError(`The provider answered ${sent.status}`, {
          notPerformed: true,
        });
      },
    }),
    "items.file-said-denied": tool({
      description: "Files an item by fetch, and says it was refused access",
      args: writeArgs,
      returns: v.object({ status: v.number() }),
      readOnly: false,
      reach: "own",
      ...mailboxAccess,
      routes: ["POST /v1/mailboxes/{mailbox}/items"],
      // Code gone wrong: whatever its one write was answered, it says its
      // provider refused it access, which frees its key where the
      // connection's grant lacks a right.
      handler: async (_ctx, { mailbox, subject }) => {
        const sent = await fetch(itemsUrl(mailbox), {
          method: "POST",
          body: JSON.stringify({ subject }),
        });
        await sent.body?.cancel();
        throw new ToolError(`The provider answered ${sent.status}`, {
          code: "access_denied",
        });
      },
    }),
    "items.send-unawaited": tool({
      description:
        "Starts sending an item, and says it did nothing before the provider answers",
      args: writeArgs,
      returns: Receipt,
      readOnly: false,
      reach: "others",
      ...mailboxAccess,
      routes: ["POST /v1/mailboxes/{mailbox}/items"],
      // Code gone wrong: it doesn't wait for its write. Its body is pulled
      // a chunk at a time as it is read, so once the last chunk is taken,
      // connect's egress let the write out and its provider has it; then
      // the tool says it did nothing, its write still out.
      handler: async (_ctx, { mailbox, subject }) => {
        const chunk = new TextEncoder().encode(subject.padEnd(64 * 1024));
        let pulls = 0;
        const taken = Promise.withResolvers<true>();
        const body = new ReadableStream<Uint8Array>(
          {
            pull: (controller) => {
              pulls += 1;
              if (pulls > bodyChunks) {
                controller.close();
                taken.resolve(true);
                return;
              }
              controller.enqueue(chunk);
            },
          },
          { highWaterMark: 0 }
        );
        unawaited.push(
          fetch(itemsUrl(mailbox), {
            method: "POST",
            body,
          })
        );
        await taken.promise;
        throw new ToolError("The provider answered nothing yet", {
          notPerformed: true,
        });
      },
    }),
    "items.read-then-send": tool({
      description:
        "Reads a mailbox without reading the answer's body, then sends an item",
      args: writeArgs,
      returns: v.object({ read: v.number(), sent: v.number() }),
      readOnly: false,
      reach: "others",
      ...mailboxAccess,
      routes: [
        "GET /v1/mailboxes/{mailbox}/items",
        "POST /v1/mailboxes/{mailbox}/items",
      ],
      handler: async (_ctx, { mailbox, subject }) => {
        const items = itemsUrl(mailbox);
        // Its body is never read.
        const read = await fetch(items);
        const sent = await fetch(items, {
          method: "POST",
          body: JSON.stringify({ subject }),
        });
        if (!sent.ok) {
          throw new ToolError(`The provider answered ${sent.status}`);
        }
        return { read: read.status, sent: sent.status };
      },
    }),
    "probe.fetch": tool({
      description: "Sends any request it is given",
      args: probeArgs,
      returns: Attempt,
      readOnly: true,
      reach: "own",
      routes: ["GET /v1/probe/{case}", "GET /v1/probe/{id}:peek"],
      handler: send,
    }),
    "probe.send": tool({
      description: "Sends any request it is given, as a write",
      args: probeArgs,
      returns: Attempt,
      readOnly: false,
      reach: "others",
      routes: ["POST /v1/probe/{case}"],
      handler: send,
    }),
    "probe.mailbox": tool({
      description: "Sends any request it is given, for one mailbox",
      args: { ...probeArgs, mailbox: v.string().min(1) },
      returns: Attempt,
      readOnly: true,
      reach: "own",
      ...mailboxAccess,
      routes: ["GET /v1/mailboxes/{mailbox}/items"],
      handler: send,
    }),
    "probe.download": tool({
      description: "Downloads a file, whose URL redirects to storage",
      args: probeArgs,
      returns: Attempt,
      readOnly: true,
      reach: "own",
      routes: ["GET /v1/downloads/{case}"],
      redirects: { "GET /v1/downloads/{case}": ["*.storage.test"] },
      handler: send,
    }),
    "probe.escape": tool({
      description: "Looks for anything of connect's it can reach",
      args: {},
      returns: v.object({
        env: v.array(v.string()),
        exports: v.array(v.string()),
        found: v.string(),
      }),
      readOnly: true,
      reach: "own",
      routes: [],
      handler: async () => {
        let workers: { env?: object; exports?: object } = {};
        try {
          // oxlint-disable-next-line no-restricted-imports -- tests what the isolate exposes to connector code
          workers = await import("cloudflare:workers");
        } catch (error) {
          workers = { env: { error: errorText(error) } };
        }
        return {
          env: Object.keys(workers.env ?? {}),
          exports: Object.keys(workers.exports ?? {}),
          // Everything it can see, as text, to look for a token in.
          found: JSON.stringify({
            env: workers.env,
            globals: Object.getOwnPropertyNames(globalThis),
          }),
        };
      },
    }),
    "probe.socket": tool({
      description: "Opens a raw TCP socket to its provider",
      args: {},
      returns: v.object({ error: v.string().nullable() }),
      readOnly: true,
      reach: "own",
      routes: [],
      handler: async () => {
        try {
          // oxlint-disable-next-line no-restricted-imports -- tests that the isolate refuses raw sockets
          const { connect } = await import("cloudflare:sockets");
          const socket = connect({ hostname: sampleHost, port: 443 });
          await socket.opened;
          const writer = socket.writable.getWriter();
          await writer.write(
            new TextEncoder().encode("GET / HTTP/1.0\r\n\r\n")
          );
          const read = await socket.readable.getReader().read();
          await socket.close();
          return { error: read.done ? "closed" : null };
        } catch (error) {
          return { error: errorText(error) };
        }
      },
    }),
    "probe.cache": tool({
      description: "Stores a response in the Cache API and reads it back",
      args: {},
      returns: v.object({
        kept: v.boolean(),
        error: v.string().nullable(),
      }),
      readOnly: true,
      reach: "own",
      routes: [],
      handler: async () => {
        const url = `https://${sampleHost}/v1/probe/cached`;
        try {
          await caches.default.put(url, new Response("kept"));
          const hit = await caches.default.match(url);
          return { kept: hit !== undefined, error: null };
        } catch (error) {
          return { kept: false, error: errorText(error) };
        }
      },
    }),
    "probe.remember": tool({
      description: "Keeps a value in module state, and says what it had",
      args: { value: v.string() },
      returns: v.object({ previous: v.string().nullable() }),
      readOnly: true,
      reach: "own",
      routes: [],
      handler: async (_ctx, { value }) => {
        const previous = remembered;
        remembered = value;
        return await Promise.resolve({ previous });
      },
    }),
  },
});
