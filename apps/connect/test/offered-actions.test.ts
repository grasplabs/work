import { env, exports } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { keepToolList } from "../src/mcp/mcp-connectors.ts";
import { addConnection, mailConnector, serverUrl, someone } from "./connect.ts";
import { mcpServerWith } from "./mcp-server.ts";

// What a workflow's builder may pick from, as connect describes it. The
// ways it can go wrong: an account of someone else's named; what a server
// lists to a person's own account offered, to become the company's; one that no
// longer works offered as if it did; an action listed once for each
// account of its app; and an app that isn't connected left out, so nobody
// learns it could be.

const test1Server = mcpServerWith([
  { name: "mail.search", readOnly: true, run: () => ({ output: {} }) },
]);
const goodServer = mcpServerWith([
  {
    name: "mail_search",
    readOnly: true,
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
    },
    run: () => ({ output: {} }),
  },
]);
const brokenServer = mcpServerWith([
  {
    name: "mail_search",
    readOnly: true,
    // An unsupported input schema (regex pattern) on one account must not hide a checkable one on another.
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", pattern: "^(a+)+$" } },
    },
    run: () => ({ output: {} }),
  },
]);
let activeServer = test1Server;

describe("the actions a workflow's builder is offered", () => {
  beforeEach(() => {
    test1Server.reset();
    goodServer.reset();
    brokenServer.reset();
    activeServer = test1Server;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (request.url !== serverUrl) {
        throw new Error(`Unexpected outbound request to ${request.url}`);
      }
      return await activeServer.answer(request);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("are every suite's, connected or not, and a server's once, as its shared accounts reach it, never a person's own", async () => {
    const person = someone("builder");
    const shared = await addConnection();
    const own = await addConnection({
      scope: "personal",
      ownerUserId: person.userId,
    });
    const theirs = await addConnection({
      scope: "personal",
      ownerUserId: "someone-else",
    });
    const suite = {
      provider: "microsoft",
      serverKind: "native",
      server: "microsoft-365",
    } as const;
    const microsoft = await addConnection(suite);
    const ownMicrosoft = await addConnection({
      ...suite,
      scope: "personal",
      ownerUserId: person.userId,
    });
    const stopped = await addConnection({ ...suite, status: "needs_reauth" });

    const offered = await exports.default.offeredActions(person);
    const reachedBy = (connector: string) => [
      ...new Set(
        offered
          .filter((action) => action.connector === connector)
          .flatMap(({ connections }) => connections)
      ),
    ];
    const names = offered.map(({ source, connector, action }) =>
      [source, connector, action].join(" ")
    );
    const mail = reachedBy(mailConnector);
    const reached = reachedBy("microsoft");

    expect({
      once: new Set(names).size === names.length,
      mail: {
        shared: mail.includes(shared),
        own: mail.includes(own),
        theirs: mail.includes(theirs),
      },
      microsoft: {
        active: reached.includes(microsoft),
        own: reached.includes(ownMicrosoft),
        stopped: reached.includes(stopped),
      },
      google: {
        offered: offered.some(({ connector }) => connector === "google"),
        reached: reachedBy("google"),
      },
      sends: offered
        .filter(({ action }) => action === "users.sendMail")
        .map(({ app, contract, readOnly, takesFiles, checkable }) => ({
          app,
          contract,
          readOnly,
          takesFiles,
          checkable,
        })),
    }).toStrictEqual({
      once: true,
      mail: { shared: true, own: false, theirs: false },
      microsoft: { active: true, own: true, stopped: false },
      google: { offered: true, reached: [] },
      sends: [
        {
          app: "Microsoft 365",
          contract: "microsoft-365.users@1",
          readOnly: false,
          takesFiles: true,
          checkable: true,
        },
      ],
    });
  });

  it("prefers a checkable shared connection over an uncheckable one for the same action", async () => {
    const person = someone("builder");
    // Newer connection caches an uncheckable schema first, so listConnections returns it before `good`.
    activeServer = brokenServer;
    const broken = await addConnection({
      createdAt: new Date("2026-10-02T00:00:00.000Z"),
    });
    await keepToolList(env, broken);

    activeServer = goodServer;
    const good = await addConnection({
      createdAt: new Date("2026-10-01T00:00:00.000Z"),
    });
    await keepToolList(env, good);

    const offered = await exports.default.offeredActions(person);
    const search = offered.find(
      ({ connector, action }) =>
        connector === mailConnector && action === "mail_search"
    );

    expect({
      checkable: search?.checkable,
      first: search?.connections[0],
      both:
        search?.connections.includes(good) === true &&
        search.connections.includes(broken),
    }).toStrictEqual({
      checkable: true,
      first: good,
      both: true,
    });
  });
});
