import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import Gateway from "../src/connect.ts";
import { standInBytes, standInPage } from "./connect-stand-in.ts";

// The gateway's threat model (GRA-1217), tried here against a
// stand-in for the clients' dispatch namespace: no dispatch namespace runs
// locally. That it holds on Cloudflare itself is the GRA-430 run's
// (scripts/qualify/run.ts, its `gateway` step).
// 1. A core reaches a script other than the one its binding's props name.
// 2. A binding with no props, or props naming a script that isn't a client
//    connect's, reaches anything.
// 3. An error names a script, the props or the namespace.
// 4. A name that isn't one of connect's methods is forwarded.
// 5. An answer of connect's holds the call it came from open: handed on as
//    it is, its disposer reaches core as a stub of the gateway's, and the
//    gateway's call stays open until core lets go of it, which core's
//    clock never does (its object then never sleeps).

const own = "grasp-abcdefgh23-connect";
const other = "grasp-ijklmnop45-connect";

/** What each stand-in connect was asked, by script. */
const asked = new Map<string, unknown[][]>();

/**
 * Names that aren't connect's methods, though a stand-in connect has a
 * method of each: were the gateway to forward one, its call would land.
 */
const strayNames = [
  "constructor",
  "connect",
  "toString",
  "toJSON",
  "valueOf",
  "_secret",
  "ctx",
  "env",
];

/** The stray names a stand-in connect was called by. */
const strays: string[] = [];

/** A stand-in connect: answers its own script name, records what it was asked. */
const connectStandIn = (script: string) => ({
  ...Object.fromEntries(
    strayNames.map((stray) => [
      stray,
      async () => {
        strays.push(stray);
        return await Promise.resolve(script);
      },
    ])
  ),
  name: async (...args: unknown[]) => {
    asked.set(script, [...(asked.get(script) ?? []), args]);
    return await Promise.resolve(script);
  },
  fetch: async () => await Promise.resolve(new Response(script)),
  fail: async () =>
    await Promise.reject(
      Object.assign(new TypeError("connect's own"), { code: "x" })
    ),
});

/** The clients' namespace, as the gateway's binding gives it: a script it hasn't got answers as Cloudflare's does. */
/** Scripts the namespace has: two clients' connects, and scripts that aren't any connect. */
const present: ReadonlySet<string> = new Set([
  own,
  other,
  "grasp-router",
  "grasp-abcdefgh23-core",
]);

const clients = {
  get: (script: string) =>
    present.has(script)
      ? connectStandIn(script)
      : {
          name: async () =>
            await Promise.reject(new Error(`Worker not found: ${script}`)),
        },
};

/**
 * The clients' namespace with the connect stand-in Worker behind each
 * client connect (vite.config.ts): the gateway's calls to it are real RPC.
 */
const overRpc = {
  get: (script: string) => {
    if (script !== own) {
      throw new Error(`Worker not found: ${script}`);
    }
    // SAFETY: vite.config.ts binds the connect stand-in Worker as CONNECT_STAND_IN.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return Reflect.get(env, "CONNECT_STAND_IN") as Fetcher;
  },
};

/** The gateway as a binding with `props` gives it to a core. */
const gatewayFor = (props: unknown, namespace: object = clients): object => {
  const context = {
    props,
    waitUntil: () => {},
    passThroughOnException: () => {},
  };
  const made: unknown = Reflect.construct(Gateway, [
    context,
    { CLIENTS: namespace },
  ]);
  if (typeof made !== "object" || made === null) {
    throw new Error("expected the gateway");
  }
  return made;
};

/** Calls `method` on `gateway` as a core's binding would. */
const call = async (
  gateway: object,
  method: string,
  ...args: unknown[]
): Promise<unknown> => {
  const found: unknown = Reflect.get(gateway, method);
  if (typeof found !== "function") {
    throw new TypeError(`The gateway has no ${method}`);
  }
  return await Reflect.apply(found, gateway, args);
};

/**
 * Where `value` holds a function, by path, its symbol keys too: what would
 * cross to core as a stub of the gateway's, holding its call open.
 */
const functionsIn = (value: unknown, path = "answer"): string[] => {
  if (typeof value === "function") {
    return [path];
  }
  if (typeof value !== "object" || value === null || value instanceof Date) {
    return [];
  }
  // A typed array's indices hold numbers: only its symbol keys can hold one.
  const keys = ArrayBuffer.isView(value)
    ? Object.getOwnPropertySymbols(value)
    : Reflect.ownKeys(value);
  return keys.flatMap((key) =>
    functionsIn(Reflect.get(value, key), `${path}.${String(key)}`)
  );
};

const failure = async (work: () => Promise<unknown>): Promise<string> => {
  try {
    await work();
    return "answered";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

describe("the gateway", () => {
  it("calls every method on the script its props name, whatever the caller passes", async () => {
    const gateway = gatewayFor({ script: own });
    asked.clear();

    const named = await call(gateway, "name", other, { script: other });
    const response = await call(
      gateway,
      "fetch",
      new Request("https://connect/")
    );
    const fetched = response instanceof Response ? await response.text() : null;

    expect({
      named,
      fetched,
      askedOwn: asked.get(own),
      askedOther: asked.get(other),
    }).toStrictEqual({
      named: own,
      fetched: own,
      askedOwn: [[other, { script: other }]],
      askedOther: undefined,
    });
  });

  it("serves no binding without props naming a client connect, and names nothing when it refuses", async () => {
    const refusals = await Promise.all(
      [
        undefined,
        {},
        { script: 42 },
        { script: "grasp-router" },
        { script: "grasp-abcdefgh23-core" },
        { script: `${own}/../x` },
        { script: "grasp-qrstuvwx67-connect" },
      ].map(
        async (props) =>
          await failure(async () => await call(gatewayFor(props), "name"))
      )
    );

    expect(new Set(refusals)).toStrictEqual(new Set(["connect unavailable"]));
  });

  it("passes connect's own errors on as they are", async () => {
    const gateway = gatewayFor({ script: own });
    let thrown: unknown;
    try {
      await call(gateway, "fail");
    } catch (error) {
      thrown = error;
    }

    expect({
      kind: thrown instanceof TypeError,
      message: thrown instanceof Error ? thrown.message : undefined,
    }).toStrictEqual({ kind: true, message: "connect's own" });
  });

  it("hands core connect's answers as data alone, holding nothing of the call they came from", async () => {
    const gateway = gatewayFor({ script: own }, overRpc);

    const page = await call(gateway, "page");
    const list = await call(gateway, "list");
    const count = await call(gateway, "count");
    const nothing = await call(gateway, "nothing");
    const response = await call(gateway, "channelFetch");
    const body = response instanceof Response ? await response.text() : null;

    expect({
      page,
      list,
      count,
      nothing,
      body,
      held: [...functionsIn(page), ...functionsIn(list)],
    }).toStrictEqual({
      page: { ...standInPage, at: new Date(standInPage.at) },
      list: [standInPage.sources[0], standInPage.sources[0]],
      count: 2,
      nothing: undefined,
      body: "connect's body",
      held: [],
    });
  });

  it("lets go of connect's answers and hands them on as connect gave them, bytes included", async () => {
    // Over real RPC, each answer carries the runtime's own disposer:
    // wrapped here, it counts how often the gateway lets go of an answer.
    const given: unknown[] = [];
    let released = 0;
    const counted = async (method: string): Promise<unknown> => {
      const answer: unknown = await call(overRpc.get(own), method);
      if (typeof answer === "object" && answer !== null) {
        const dispose: unknown = Reflect.get(answer, Symbol.dispose);
        // Only the runtime's own disposer is counted: an answer without
        // one counts nothing.
        if (typeof dispose === "function") {
          Reflect.set(answer, Symbol.dispose, () => {
            released += 1;
            Reflect.apply(dispose, answer, []);
          });
        }
      }
      given.push(answer);
      return answer;
    };
    const methods = ["page", "list", "file", "tarball"];
    const counting = {
      get: () =>
        Object.fromEntries(
          methods.map((method) => [method, async () => await counted(method)])
        ),
    };
    const gateway = gatewayFor({ script: own }, counting);

    const handed: unknown[] = [];
    for (const method of methods) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time
      handed.push(await call(gateway, method));
    }

    expect({
      handed,
      held: handed.flatMap((answer) => functionsIn(answer)),
      released,
      copied: handed.filter((answer, at) => answer !== given[at]).length,
    }).toStrictEqual({
      handed: [
        { ...standInPage, at: new Date(standInPage.at) },
        [standInPage.sources[0], standInPage.sources[0]],
        { name: "a.pdf", bytes: new Uint8Array(standInBytes) },
        new Uint8Array(standInBytes),
      ],
      held: [],
      released: 4,
      copied: 0,
    });
  });

  it("forwards no name that isn't one of connect's methods", async () => {
    const gateway = gatewayFor({ script: own });
    strays.length = 0;
    for (const stray of strayNames) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time
      await failure(async () => await call(gateway, stray));
    }

    // `then` above all is no method, or an RPC answer of the gateway would
    // be awaited into connect.
    expect({
      thenable: typeof Reflect.get(gateway, "then"),
      reachedConnect: strays,
      symbol: typeof Reflect.get(gateway, Symbol.iterator),
    }).toStrictEqual({
      thenable: "undefined",
      reachedConnect: [],
      symbol: "undefined",
    });
  });
});
