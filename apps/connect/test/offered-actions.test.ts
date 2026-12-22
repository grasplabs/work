import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { addConnection, mailConnector, serverUrl, someone } from "./connect.ts";
import { fakeMcpServer } from "./mcp-server.ts";

// What a workflow's builder may pick from, as connect describes it. The
// ways it can go wrong: an account of someone else's named; what a server
// lists to a person's own account offered, to become the company's; one that no
// longer works offered as if it did; an action listed once for each
// account of its app; and an app that isn't connected left out, so nobody
// learns it could be.

fakeMcpServer(serverUrl, [
  { name: "mail.search", readOnly: true, run: () => ({ output: {} }) },
]);

describe("the actions a workflow's builder is offered", () => {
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
});
