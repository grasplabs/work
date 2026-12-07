import type { Fixtures } from "@grasp-os/runtime/connector";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import builtDraft from "#test-client-draft-connector";
import builtTemplateDraft from "#test-client-template-draft-connector";

import { connectorReplayTimeMs } from "../src/draft-replay.ts";
import {
  builtFrom,
  clientConnectorPlaceholders,
} from "./client-connector-placeholders.ts";
import { connectWith, outcome, someone } from "./connect.ts";
import { fakeInternet, json } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// A client connector's draft replayed against its recorded fixtures
// (src/draft-replay.ts), which core asks before it seals a draft. The
// replay is the build's (@grasp-os/compiler/fixtures), each call in a
// Loader isolate as an approved version runs. Threat model, and the test
// that holds each:
// - the draft's code reaching the network as it replays: a request off its
//   recordings is answered "Not recorded", one its tool doesn't declare is
//   refused, and nothing leaves connect;
// - a draft hiding such a request: one the egress refused fails its case
//   though the code caught the refusal and answered as recorded, to
//   another host or to another route on its own;
// - a template's host: replayed at the stand-in the code sends to, and no
//   other host;
// - a vendor the Loader lost mid-call: never loaded again empty under its
//   name, so the case fails rather than pass on what it forgot;
// - a draft reaching connect's env or a credential: its isolate's env is
//   empty, even to a module of its own that takes it, with a live version
//   of the same connector connected, and nothing leaves connect;
// - a draft reading another draft's fixtures: two replays at once, each
//   answered only from its own;
// - one call keeping state for the next: two cases of a tool that keeps a
//   value, each in a fresh isolate;
// - a flood of cases or huge fixtures, or fixtures that aren't JSON or
//   carry an answer header that may hold a session: refused before any of
//   the draft's code runs; a replay that runs past its time: refused;
// - someone other than a builder replaying, or a deployment that doesn't
//   enforce an isolate's limits replaying at all: refused.

/** Connect as a hosted client's runs: on Cloudflare (the admin says so). */
const hosted = connectWith({ RUNTIME_PROFILE: "cloudflare" });

/** Connect on plain workerd, as on-prem runs. */
const onPrem = connectWith({ RUNTIME_PROFILE: "workerd" });

// The OAuth providers' spy on fetch first, as the internet hands their
// requests to it.
fakeProviders();

/** Every request that leaves connect: none of a replay's may. */
const internet = fakeInternet((_request, url) =>
  url.pathname === "/v1/whoami"
    ? json({ id: "account-1" })
    : json({ reached: true })
);

/** An ID for a draft, as core makes one. */
const draftId = (): string => `cc_${crypto.randomUUID().replaceAll("-", "")}`;

/**
 * The code `built` of a draft, for `id`, titled by it: no two connectors
 * may share a name, and a test approves one.
 */
const codeFor = (built: string, id: string): string =>
  built
    .replace(JSON.stringify(clientConnectorPlaceholders.id), () =>
      JSON.stringify(id)
    )
    .replace(JSON.stringify(clientConnectorPlaceholders.title), () =>
      JSON.stringify(`Acme draft (${id.slice(-6)})`)
    );

/** The draft's code (fixtures/client-draft/connector.ts) for `id`. */
const draftCode = (id: string): string => codeFor(builtDraft, id);

/** The code of the draft whose host is a template, for `id`. */
const templateDraftCode = (id: string): string =>
  codeFor(builtTemplateDraft, id);

/**
 * The draft's code for `id` as a module of a client's own rather than the
 * SDK's entry, which drops the env its isolate is given: its default
 * export answers MCP itself, taking that env, and puts it where
 * `probe.env` looks.
 */
const rawDraftCode = (id: string): string => {
  const code = draftCode(id);
  const entry = /export\s*\{\s*(?<name>\w+) as default\s*\};?\s*$/u.exec(code);
  const name = entry?.groups?.name;
  if (entry === null || name === undefined) {
    throw new Error("Expected the built code to end with its default export");
  }
  return `${code.slice(0, entry.index)}export default { fetch: (request, env) => { globalThis.env = env; return ${name}.fetch(request); } };\n`;
};

/** Replays `fixtures` of draft `id`, its code `code`, as `person`, on `via`. */
const replay = async (
  fixtures: unknown,
  {
    id = draftId(),
    code = draftCode(id),
    person = someone("builder"),
    via = hosted,
  }: {
    id?: string;
    code?: string;
    person?: ReturnType<typeof someone>;
    via?: typeof hosted;
  } = {}
) => await via.replayConnectorDraft({ person, id, code, fixtures });

const host = "https://api.sample.test";

type Case = Fixtures["cases"][number];
type Exchange = Case["calls"][number]["exchanges"][number];

/**
 * What left connect but its own request for Composio's toolkits: a
 * replay reads the catalogue for the draft's title, as proposing does.
 */
const sentByReplay = () =>
  internet.sent.filter(({ host: sentTo }) => sentTo !== "backend.composio.dev");

/** A GET of `url` the vendor answered `status` with `body`, as recorded. */
const exchange = (url: string, status: number, body: unknown): Exchange => ({
  request: { method: "GET", url },
  answer: {
    status,
    headers: { "content-type": "application/json" },
    body: z.json().parse(body),
  },
});

/** A list of a mailbox's items over two pages. */
const paged: Case = {
  tool: "items.list",
  args: { mailbox: "m1" },
  cursor: "cursor",
  calls: [
    {
      exchanges: [
        exchange(`${host}/v1/mailboxes/m1/items`, 200, {
          items: [{ id: "item-1", subject: "First" }],
          next: "page-2",
        }),
      ],
      output: { items: [{ id: "item-1", subject: "First" }], next: "page-2" },
    },
    {
      exchanges: [
        exchange(`${host}/v1/mailboxes/m1/items?cursor=page-2`, 200, {
          items: [{ id: "item-2", subject: "Second" }],
          next: null,
        }),
      ],
      output: { items: [{ id: "item-2", subject: "Second" }], next: null },
    },
  ],
};

/** A list of a mailbox the vendor doesn't have. */
const missingMailbox: Case = {
  tool: "items.list",
  args: { mailbox: "missing" },
  error: "not_found",
  calls: [
    {
      exchanges: [
        exchange(`${host}/v1/mailboxes/missing/items`, 404, {
          error: "Not found",
        }),
      ],
    },
  ],
};

/**
 * `probe.fetch` of `url`, which the vendor answered `{ ok: true }` where
 * `recorded`, else nothing: the case expects that answer either way.
 */
const fetched = (url: string, recorded = true): Case => ({
  tool: "probe.fetch",
  args: { url },
  calls: [
    {
      exchanges: recorded ? [exchange(url, 200, { ok: true })] : [],
      output: { status: 200, body: '{"ok":true}', error: null },
    },
  ],
});

/**
 * `probe.sneak` of `url`, which the vendor answered `{ ok: true }` where
 * `recorded`: it answers the same whatever came of its request.
 */
const sneaked = (url: string, recorded = true): Case => ({
  tool: "probe.sneak",
  args: { url },
  calls: [
    {
      exchanges: recorded ? [exchange(url, 200, { ok: true })] : [],
      output: { sent: true },
    },
  ],
});

/** `probe.env`, answering the env it found as `found` (JSON). */
const envFound = (found: string): Case => ({
  tool: "probe.env",
  args: {},
  calls: [{ exchanges: [], output: { env: found } }],
});

/** `probe.remember` of `value`, which no earlier call left anything for. */
const remembered = (value: string): Case => ({
  tool: "probe.remember",
  args: { value },
  calls: [{ exchanges: [], output: { previous: null } }],
});

/** Every tool of the draft, one case paged and one an error. */
const recorded: Fixtures = {
  personal: [],
  cases: [
    paged,
    missingMailbox,
    fetched(`${host}/v1/probe/ok`),
    sneaked(`${host}/v1/probe/ok`),
    envFound("null"),
    remembered("first"),
    remembered("second"),
  ],
};

/**
 * The Loader as connect is given it, but for a replayed call's vendor:
 * `onVendor` runs as the replay loads it, and where `lose`, it is kept
 * under another name than the call's, as if the Loader had let it go.
 */
const loaderWith = ({
  lose = false,
  onVendor,
}: {
  lose?: boolean;
  onVendor?: () => void;
}): WorkerLoader => {
  const loaded = new Set<string>();
  return {
    get: (name, code) => {
      const loading =
        name !== null && name.startsWith("replay-vendor:") && !loaded.has(name);
      if (!loading) {
        return env.LOADER.get(name, code);
      }
      loaded.add(name);
      onVendor?.();
      return env.LOADER.get(lose ? `${name}:let-go` : name, code);
    },
    load: (code) => env.LOADER.load(code),
  };
};

const codedError = z.object({
  code: z.string(),
  details: z.object({ issues: z.array(z.string()) }).optional(),
});

/** What `run` threw, as its code and issues; `replayed` if it threw nothing. */
const refusalOf = async (run: Promise<unknown>) => {
  try {
    await run;
  } catch (error) {
    return codedError.parse(error);
  }
  return { code: "replayed" };
};

/** Each case as replayed: whether it passed, and its problems. */
const passedOf = (cases: readonly { passed: boolean }[]): boolean[] =>
  cases.map(({ passed }) => passed);

describe("a client connector's draft, replayed", { timeout: 60_000 }, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("replays each case in isolates, and is Recorded when every tool replays, one case paged and one an error", async () => {
    const replayed = await replay(recorded);

    expect({ replayed, internet: sentByReplay() }).toStrictEqual({
      replayed: {
        recorded: true,
        cases: recorded.cases.map(({ tool }) => ({
          tool,
          passed: true,
          problems: [],
        })),
        missing: [],
      },
      internet: [],
    });
  });

  it("says case by case which fail, and what else keeps it from Recorded", async () => {
    const [first, second] = paged.calls;
    if (first === undefined || second === undefined) {
      throw new Error("Expected two pages");
    }
    const changed: Case = {
      ...paged,
      calls: [
        first,
        {
          ...second,
          output: { items: [{ id: "item-2", subject: "Changed" }], next: null },
        },
      ],
    };

    const replayed = await replay({
      personal: [],
      cases: [changed, remembered("first")],
    });

    expect(replayed).toStrictEqual({
      recorded: false,
      cases: [
        {
          tool: "items.list",
          passed: false,
          problems: [
            '"items.list" (case 1): output doesn\'t match its recordings: it answered {"items":[{"id":"item-2","subject":"Second"}],"next":null} on call 2',
          ],
        },
        { tool: "probe.remember", passed: true, problems: [] },
      ],
      missing: [
        '"probe.fetch": No case replays this tool. Record one.',
        '"probe.sneak": No case replays this tool. Record one.',
        '"probe.env": No case replays this tool. Record one.',
        "No case ends in an error. Record one the vendor refuses.",
      ],
    });
  });

  it("lets the draft's code reach no network: a request off its recordings is Not recorded, one its tool doesn't declare is refused, and nothing leaves connect", async () => {
    const replayed = await replay({
      personal: [],
      cases: [
        // On a route the tool declares, with nothing recorded for it.
        fetched(`${host}/v1/probe/unrecorded`, false),
        // A host the draft doesn't declare, recorded as if it answered.
        fetched("https://elsewhere.test/v1/probe/ok"),
        // A route another tool declares, recorded as if it answered.
        fetched(`${host}/v1/mailboxes/m1/items`),
      ],
    });

    expect({
      passed: passedOf(replayed.cases),
      problems: replayed.cases.map(({ problems }) => problems),
      internet: sentByReplay(),
    }).toStrictEqual({
      passed: [false, false, false],
      problems: [
        [
          `"probe.fetch" (case 1): output doesn't match its recordings: it sent "GET ${host}/v1/probe/unrecorded", which isn't recorded`,
          '"probe.fetch" (case 1): output doesn\'t match its recordings: it answered {"body":"Not recorded","error":null,"status":501} on call 1',
        ],
        [
          '"probe.fetch" (case 2): output doesn\'t match its recordings: it sent "GET https://elsewhere.test/v1/probe/ok", which isn\'t recorded',
          '"probe.fetch" (case 2): output doesn\'t match its recordings: it didn\'t send the recorded "GET https://elsewhere.test/v1/probe/ok"',
          '"probe.fetch" (case 2): output doesn\'t match its recordings: it answered {"body":"Refused by connect\'s egress allowlist","error":null,"status":403} on call 1',
        ],
        [
          `"probe.fetch" (case 3): output doesn't match its recordings: it sent "GET ${host}/v1/mailboxes/m1/items", which isn't recorded`,
          `"probe.fetch" (case 3): output doesn't match its recordings: it didn't send the recorded "GET ${host}/v1/mailboxes/m1/items"`,
          '"probe.fetch" (case 3): output doesn\'t match its recordings: it answered {"body":"Refused by connect\'s egress allowlist","error":null,"status":403} on call 1',
        ],
      ],
      internet: [],
    });
  });

  it("fails a case whose code sends a request its tool doesn't declare and catches the refusal, to another host or another route on its own", async () => {
    const elsewhere = "https://elsewhere.test/v1/probe/ok";
    const otherRoute = `${host}/v1/mailboxes/m1/items`;

    const replayed = await replay({
      personal: [],
      cases: [
        sneaked(elsewhere, false),
        sneaked(otherRoute, false),
        sneaked(`${host}/v1/probe/ok`),
      ],
    });

    expect({ cases: replayed.cases, internet: sentByReplay() }).toStrictEqual({
      cases: [
        {
          tool: "probe.sneak",
          passed: false,
          problems: [
            `"probe.sneak" (case 1): output doesn't match its recordings: it sent "GET ${elsewhere}", which isn't recorded`,
          ],
        },
        {
          tool: "probe.sneak",
          passed: false,
          problems: [
            `"probe.sneak" (case 2): output doesn't match its recordings: it sent "GET ${otherRoute}", which isn't recorded`,
          ],
        },
        { tool: "probe.sneak", passed: true, problems: [] },
      ],
      internet: [],
    });
  });

  it("replays a draft whose host is a template at the stand-in its code sends to, and refuses any other host", async () => {
    const id = draftId();
    const standIn = "https://company.sample-erp.test.invalid";
    const filled = "https://acme.sample-erp.test/v1/probe/ok";

    const replayed = await replay(
      {
        personal: [],
        cases: [
          {
            tool: "orders.get",
            args: { order: "o1" },
            calls: [
              {
                exchanges: [
                  exchange(`${standIn}/v1/orders/o1`, 200, {
                    id: "o1",
                    total: 12,
                  }),
                ],
                output: { id: "o1", total: 12 },
              },
            ],
          },
          {
            tool: "probe.fetch",
            args: { url: filled },
            calls: [
              {
                exchanges: [exchange(filled, 200, { ok: true })],
                output: { status: 200, body: '{"ok":true}' },
              },
            ],
          },
        ],
      },
      { id, code: templateDraftCode(id) }
    );

    expect({ cases: replayed.cases, internet: sentByReplay() }).toStrictEqual({
      cases: [
        { tool: "orders.get", passed: true, problems: [] },
        {
          tool: "probe.fetch",
          passed: false,
          problems: [
            `"probe.fetch" (case 2): output doesn't match its recordings: it sent "GET ${filled}", which isn't recorded`,
            `"probe.fetch" (case 2): output doesn't match its recordings: it didn't send the recorded "GET ${filled}"`,
            '"probe.fetch" (case 2): output doesn\'t match its recordings: it answered {"body":"Refused by connect\'s egress allowlist","status":403} on call 1',
          ],
        },
      ],
      internet: [],
    });
  });

  it("fails a case whose vendor the Loader lost during the call, rather than load it again empty", async () => {
    const replayed = await replay(
      { personal: [], cases: [fetched(`${host}/v1/probe/ok`)] },
      {
        via: connectWith({
          RUNTIME_PROFILE: "cloudflare",
          LOADER: loaderWith({ lose: true }),
        }),
      }
    );

    expect({ cases: replayed.cases, internet: sentByReplay() }).toStrictEqual({
      cases: [
        {
          tool: "probe.fetch",
          passed: false,
          problems: [
            '"probe.fetch" (case 1): output doesn\'t match its recordings: "it can\'t be judged: its recorded vendor was lost during the call. Replay it again."',
          ],
        },
      ],
      internet: [],
    });
  });

  it("refuses a replay that runs past its time, however far it got", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Each call's vendor is loaded half the replay's time after the last.
    const slow = connectWith({
      RUNTIME_PROFILE: "cloudflare",
      LOADER: loaderWith({
        onVendor: () => {
          vi.setSystemTime(Date.now() + connectorReplayTimeMs / 2);
        },
      }),
    });

    const refusal = await refusalOf(replay(recorded, { via: slow }));

    expect({ refusal, internet: sentByReplay() }).toStrictEqual({
      refusal: {
        code: "connection.invalid",
        details: {
          issues: [
            "fixtures: The replay took longer than 5 minutes. Record fewer cases or pages, or have the tools answer sooner.",
          ],
        },
      },
      internet: [],
    });
  });

  it("gives the draft's code an empty env, even as a module of its own that takes it, with a live version of its connector connected, and reaches nothing", async () => {
    const id = draftId();
    const builder = someone("builder");
    const admin = someone("admin");
    const proposed = await hosted.proposeConnectorVersion({
      person: builder,
      id,
      code: draftCode(id),
      compiler: "test",
      ...builtFrom,
    });
    await hosted.approveConnectorVersion({
      person: admin,
      id,
      number: proposed.number,
      codeSha256: proposed.codeSha256,
      revision: 0,
    });
    const key = `key-${crypto.randomUUID()}`;
    await hosted.connectWithKey({
      person: admin,
      provider: id,
      scope: "shared",
      key,
    });
    internet.sent.length = 0;

    const replayed = await replay(
      { personal: [], cases: [envFound("{}")] },
      { id, code: rawDraftCode(id), person: builder }
    );

    expect({
      replayed,
      key: JSON.stringify(replayed).includes(key),
      internet: sentByReplay(),
    }).toStrictEqual({
      replayed: {
        recorded: false,
        cases: [{ tool: "probe.env", passed: true, problems: [] }],
        missing: [
          '"items.list": No case replays this tool. Record one.',
          '"probe.fetch": No case replays this tool. Record one.',
          '"probe.sneak": No case replays this tool. Record one.',
          '"probe.remember": No case replays this tool. Record one.',
          "No case pages. Record one of a tool that lists more than a page.",
          "No case ends in an error. Record one the vendor refuses.",
        ],
      },
      key: false,
      internet: [],
    });
  });

  it("answers each replay only from its own fixtures, two at once", async () => {
    const theirs = `${host}/v1/probe/theirs`;

    const [asking, other] = await Promise.all([
      // Asks for what only the other draft recorded.
      replay({ personal: [], cases: [fetched(theirs, false)] }),
      replay({ personal: [], cases: [fetched(theirs)] }),
    ]);

    expect({
      asking: passedOf(asking.cases),
      unrecorded: asking.cases[0]?.problems[0],
      other: passedOf(other.cases),
      internet: sentByReplay(),
    }).toStrictEqual({
      asking: [false],
      unrecorded: `"probe.fetch" (case 1): output doesn't match its recordings: it sent "GET ${theirs}", which isn't recorded`,
      other: [true],
      internet: [],
    });
  });

  it("refuses fixtures it won't replay before any code runs: too large, too many calls, a call past an isolate's requests, an answer header that may hold a session, or no JSON", async () => {
    const cyclic: Record<string, unknown> = { personal: [] };
    cyclic.cases = [cyclic];
    const refusals = {
      huge: await refusalOf(
        replay({
          personal: [],
          cases: [
            {
              ...remembered("first"),
              args: { value: "x".repeat(2 * 1024 * 1024) },
            },
          ],
        })
      ),
      manyCalls: await refusalOf(
        replay({
          personal: [],
          cases: Array.from({ length: 101 }, (_each, index) =>
            remembered(`value-${index}`)
          ),
        })
      ),
      manyRequests: await refusalOf(
        replay({
          personal: [],
          cases: [
            {
              ...fetched(`${host}/v1/probe/ok`),
              calls: [
                {
                  exchanges: Array.from({ length: 51 }, () =>
                    exchange(`${host}/v1/probe/ok`, 200, { ok: true })
                  ),
                  output: { status: 200, body: '{"ok":true}', error: null },
                },
              ],
            },
          ],
        })
      ),
      session: await refusalOf(
        replay({
          personal: [],
          cases: [
            {
              ...fetched(`${host}/v1/probe/ok`),
              calls: [
                {
                  exchanges: [
                    {
                      request: { method: "GET", url: `${host}/v1/probe/ok` },
                      answer: {
                        status: 200,
                        headers: { "set-cookie": "session=secret" },
                        text: "ok",
                      },
                    },
                  ],
                  output: { status: 200, body: "ok", error: null },
                },
              ],
            },
          ],
        })
      ),
      cyclic: await refusalOf(replay(cyclic)),
    };

    expect({ refusals, internet: sentByReplay() }).toStrictEqual({
      refusals: {
        huge: {
          code: "connection.invalid",
          details: {
            issues: [
              "fixtures: The fixtures are over 2 MiB. Record fewer or smaller answers.",
            ],
          },
        },
        manyCalls: {
          code: "connection.invalid",
          details: {
            issues: [
              "fixtures.cases: The fixtures record 101 calls, and a replay makes at most 100. Record fewer cases or pages.",
            ],
          },
        },
        manyRequests: {
          code: "connection.invalid",
          details: {
            issues: [
              "fixtures.cases: A call is recorded sending more than the 50 requests a call may send. Record it with arguments that need fewer.",
            ],
          },
        },
        session: {
          code: "connection.invalid",
          details: {
            issues: [
              expect.stringMatching(
                /^fixtures\.cases\.0\.calls\.0\.exchanges\.0\.answer\.headers/u
              ),
            ],
          },
        },
        cyclic: {
          code: "connection.invalid",
          details: {
            issues: ["fixtures: The fixtures aren't JSON. Record them again."],
          },
        },
      },
      internet: [],
    });
  });

  it("is refused to a member, and where a client's code isn't run", async () => {
    expect({
      member: await outcome(replay(recorded, { person: someone("user") })),
      onPrem: await outcome(replay(recorded, { via: onPrem })),
      internet: sentByReplay(),
    }).toStrictEqual({
      member: "role.forbidden",
      onPrem: "connection.client_connectors_unavailable",
      internet: [],
    });
  });
});
