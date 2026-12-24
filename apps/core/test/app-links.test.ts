import { appIdSchema } from "@grasp-os/shared/ids";
import type { Role } from "@grasp-os/shared/roles";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { revokeRelease } from "../src/release-retention.ts";
import { testApp } from "./app-definitions.ts";
import type { TestSource } from "./app-definitions.ts";
import { commitApp, ordinaryData } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { makeLive } from "./live-version.ts";
import { notesFiles, notesSpec } from "./notes-client-app.ts";
import { enteredFrame, markedBuild } from "./page-frames.ts";
import { person as actingPerson } from "./sealed-apps.ts";
import { openRpc, signedInApi } from "./sign-in.ts";

// An App's external links (spec 10.7.7, 32.3), as Grasp's page around a
// running App's frame asks core over the tab's own connection
// (`PagesApi.checkLink`, `openLink`; core's page-links.ts): which URL may
// open through the App's `binding.links` declaration, for whom, through
// which build, and the record of each opened. From the threat model on
// GRA-762: adversarial URLs (userinfo, Unicode names and punycode, ports,
// trailing dots, schemes, private networks, redirects through an allowed
// origin), a revoked permission or build, another site
// or another person asking, and what the record keeps.

const idp = mockIdp();

const declared = [
  "https://help.example.com",
  "https://docs.example.com:8443",
  "https://xn--bcher-kva.example",
];

/** The Notes App, with permissions to open links to `origins` and to read files. */
const linkedFiles = (origins: readonly string[] | null = declared) =>
  testApp(
    {
      ...notesSpec,
      bindings: [
        ...(origins === null
          ? []
          : [`binding.links({ origins: ${JSON.stringify(origins)} })`]),
        'binding.files({ operations: ["read"] })',
      ],
    },
    notesFiles.files
  );

const personApi = async (role: Role) => await signedInApi(idp, role);

type Person = Awaited<ReturnType<typeof personApi>>;

/** Commits `files` to `app` and makes it current. */
const released = async (
  builder: Person,
  app: string,
  files: TestSource
): Promise<number> => {
  const { version } = await commitApp(builder.api, app, files);
  await makeLive(env, await builder.api.whoami(), app, version);
  return version;
};

/**
 * `person`'s open page of `app`: the build its frame runs, as the page
 * names it, and what the page asks core of a link for it, over a
 * connection of the person's (one answered by core as `coreEnv` has it,
 * when given).
 */
const pageOf = async (person: Person, app: string, coreEnv?: Env) => {
  const build = markedBuild(
    await enteredFrame(await person.api.pages.open(app))
  );
  const held =
    coreEnv === undefined
      ? undefined
      : await openRpc(person.session, { coreEnv });
  const { pages } = held?.core.authenticate() ?? person.api;
  const channel = {
    check: async (resource: string, url: string) =>
      await pages.checkLink(app, build, resource, url),
    open: async (
      resource: string,
      url: string,
      intent: "activation" | "confirmation"
    ) => await pages.openLink(app, build, resource, url, intent),
  };
  return { build, channel };
};

/**
 * A builder's App declaring links, current and published (a draft is its
 * builders' alone), open in their page.
 */
const openedApp = async (
  files = linkedFiles(),
  {
    ordinary = true,
  }: {
    /** Whether an admin classified the App's data `ordinary`. */
    ordinary?: boolean;
  } = {}
) => {
  const builder = await personApi("builder");
  const { id } = await builder.api.apps.create({ name: "Notes" });
  const version = await released(builder, id, files);
  if (ordinary) {
    await ordinaryData(id);
  }
  return {
    app: id,
    version,
    builder,
    page: await pageOf(builder, id),
  };
};

/**
 * Core's database with the first read of App `app`'s page delivery held
 * once it is reached (page-delivery.ts `deliveryStateOf`): a link's ask
 * waits there, past its admission and before its decision, until
 * `release`.
 */
const pausedAtTrust = (app: string) => {
  const reached = Promise.withResolvers<null>();
  const letGo = Promise.withResolvers<null>();
  let taken = false;
  const held = (statement: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(statement, {
      get: (target, property) => {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") {
          return value;
        }
        if (property === "bind") {
          return (...binds: unknown[]): D1PreparedStatement => {
            const bound = target.bind(...binds);
            if (taken || !binds.includes(app)) {
              return bound;
            }
            taken = true;
            return new Proxy(bound, {
              get: (inner, key) => {
                const call: unknown = Reflect.get(inner, key);
                return typeof call === "function"
                  ? async (...args: unknown[]): Promise<unknown> => {
                      reached.resolve(null);
                      await letGo.promise;
                      return await Reflect.apply(call, inner, args);
                    }
                  : call;
              },
            });
          };
        }
        return (...args: unknown[]): unknown =>
          Reflect.apply(value, target, args);
      },
    });
  const db = new Proxy(env.DB, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property);
      if (property === "prepare") {
        return (query: string): D1PreparedStatement => {
          const statement = target.prepare(query);
          return query.includes("screen_policies")
            ? held(statement)
            : statement;
        };
      }
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
  return {
    db,
    reached: reached.promise,
    release: () => {
      letGo.resolve(null);
    },
  };
};

/** The code `promise` was refused with, or "opened". */
const outcomeOf = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
    return "opened";
  } catch (error) {
    return typeof error === "object" && error !== null && "code" in error
      ? error.code
      : "unknown";
  }
};

/** The links the audit log has opened of `app`, each as its detail says. */
const linksOpened = async (
  app: string
): Promise<{ actor: unknown; detail: unknown }[]> => {
  const events = await allEvents();
  return events
    .filter(
      ({ action, target }) => action === "app.link_opened" && target?.id === app
    )
    .map(({ actor, detail }) => ({ actor, detail }));
};

describe("an App's external links", { timeout: 120_000 }, () => {
  it("opens a URL its declaration allows, as core parsed it, and records the open without its path", async () => {
    const { app, version, builder, page } = await openedApp();
    const url = "https://help.example.com/guide?customer=ada#billing";

    const checked = await page.channel.check("links", url);
    const opened = await page.channel.open("links", url, "activation");

    expect({
      checked,
      opened,
      recorded: await linksOpened(app),
    }).toStrictEqual({
      checked: {
        url,
        origin: "https://help.example.com",
        confirm: false,
      },
      opened: { url, origin: "https://help.example.com", confirm: false },
      recorded: [
        {
          actor: { type: "person", userId: builder.userId },
          detail: {
            resource: "links",
            origin: "https://help.example.com",
            version,
            intent: "activation",
          },
        },
      ],
    });
  });

  it("decides on the URL's own origin, whatever its text says", async () => {
    const { app, page } = await openedApp();
    // A sample of each kind, within one person's burst of requests: the
    // pure rules are app-link-limits.test.ts's, case by case.
    const cases = {
      userinfoBefore: "https://evil.test@help.example.com/",
      emptyUserinfo: "https://:@help.example.com/",
      lookAlike: "https://help.exаmple.com/",
      defaultPort: "https://help.example.com:443/x",
      otherPort: "https://help.example.com:8443/x",
      declaredPort: "https://docs.example.com:8443/api",
      trailingDot: "https://help.example.com./",
      script: ["javascript", "alert(1)"].join(":"),
      plainHttp: "http://help.example.com/",
      backslashes: "https:\\\\help.example.com\\",
      privateAddress: "https://10.0.0.1/",
      tooLong: `https://help.example.com/${"a".repeat(2048)}`,
    };
    const decided: Record<string, unknown> = {};
    for (const [name, url] of Object.entries(cases)) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time, as a person clicks
      decided[name] = await outcomeOf(page.channel.check("links", url));
    }
    const punycode = await page.channel.check(
      "links",
      "https://bücher.example/katalog"
    );

    expect({
      decided,
      punycode,
      recorded: await linksOpened(app),
    }).toStrictEqual({
      decided: {
        userinfoBefore: "link.not_allowed",
        emptyUserinfo: "link.not_allowed",
        lookAlike: "link.not_allowed",
        defaultPort: "opened",
        otherPort: "link.not_allowed",
        declaredPort: "opened",
        trailingDot: "link.not_allowed",
        script: "link.not_allowed",
        plainHttp: "link.not_allowed",
        backslashes: "link.invalid",
        privateAddress: "link.not_allowed",
        tooLong: "link.invalid",
      },
      // The ASCII origin, as the confirmation names it.
      punycode: {
        url: "https://xn--bcher-kva.example/katalog",
        origin: "https://xn--bcher-kva.example",
        confirm: false,
      },
      // Checking records nothing.
      recorded: [],
    });
  });

  it("opens a redirect through an allowed origin as given, and fetches nothing", async () => {
    const { page } = await openedApp();
    const fetched = vi.spyOn(globalThis, "fetch");
    const url = "https://help.example.com/out?to=https://evil.test/";
    try {
      const opened = await page.channel.open("links", url, "confirmation");
      expect({
        opened: opened.url,
        fetched: fetched.mock.calls.filter(([target]) =>
          String(target instanceof Request ? target.url : target).includes(
            "example.com"
          )
        ).length,
      }).toStrictEqual({ opened: url, fetched: 0 });
    } finally {
      fetched.mockRestore();
    }
  });

  it("opens nothing through a resource that isn't a links declaration, or isn't declared", async () => {
    const { page } = await openedApp();
    const url = "https://help.example.com/";

    expect({
      files: await outcomeOf(page.channel.check("files", url)),
      none: await outcomeOf(page.channel.check("elsewhere", url)),
    }).toStrictEqual({ files: "link.not_allowed", none: "link.not_allowed" });
  });

  it("opens nothing once its version no longer declares the links, or for a person who lost their role", async () => {
    const { app, builder } = await openedApp();
    const colleague = await personApi("user");
    await builder.api.apps.members.add(app, {
      type: "person",
      id: colleague.userId,
      role: "user",
    });
    const theirs = await pageOf(colleague, app);
    const url = "https://help.example.com/";
    const before = await outcomeOf(theirs.channel.check("links", url));
    await builder.api.apps.members.remove(app, {
      type: "person",
      id: colleague.userId,
    });
    const roleLost = await outcomeOf(theirs.channel.check("links", url));

    // A version without the declaration, opened.
    await released(builder, app, linkedFiles(null));
    const reopened = await pageOf(builder, app);
    const undeclared = await outcomeOf(reopened.channel.check("links", url));

    expect({
      before,
      roleLost: /^(?:app\.not_found|permission\.denied)$/u.test(
        String(roleLost)
      ),
      undeclared,
    }).toStrictEqual({
      before: "opened",
      roleLost: true,
      undeclared: "link.not_allowed",
    });
  });

  it("opens nothing for anyone once its App is archived, builders included, and opens again once it is restored", async () => {
    const { app, builder, page } = await openedApp();
    const url = "https://help.example.com/";
    const before = await outcomeOf(page.channel.check("links", url));
    await builder.api.apps.archive(app);
    const archived = {
      check: await outcomeOf(page.channel.check("links", url)),
      open: await outcomeOf(page.channel.open("links", url, "activation")),
    };
    await builder.api.apps.restore(app);
    const restored = await outcomeOf(page.channel.check("links", url));

    expect({ before, archived, restored }).toStrictEqual({
      before: "opened",
      archived: { check: "app.archived", open: "app.archived" },
      restored: "opened",
    });
  });

  it("opens nothing through an ask admitted before its App was archived, decided after", async () => {
    const { app, builder } = await openedApp();
    const url = "https://help.example.com/";
    // Admitted while the App is in use, held before its decision while
    // the App is archived, then let go.
    const across = async (
      ask: (
        channel: Awaited<ReturnType<typeof pageOf>>["channel"]
      ) => Promise<unknown>
    ): Promise<unknown> => {
      const paused = pausedAtTrust(app);
      const { channel } = await pageOf(builder, app, {
        ...env,
        DB: paused.db,
      });
      const answer = outcomeOf(ask(channel));
      await paused.reached;
      await builder.api.apps.archive(app);
      paused.release();
      const decided = await answer;
      await builder.api.apps.restore(app);
      return decided;
    };

    expect({
      check: await across(async (channel) => await channel.check("links", url)),
      open: await across(
        async (channel) => await channel.open("links", url, "activation")
      ),
    }).toStrictEqual({ check: "app.archived", open: "app.archived" });
  });

  it("opens nothing through a release revoked since its page opened", async () => {
    const { app, version, page } = await openedApp();
    await revokeRelease(
      env,
      await actingPerson("admin"),
      { app: appIdSchema.parse(app), version },
      "Leaks data"
    );

    await expect(
      outcomeOf(
        page.channel.open("links", "https://help.example.com/", "activation")
      )
    ).resolves.toBe("page.revoked");
    await expect(linksOpened(app)).resolves.toStrictEqual([]);
  });

  it("opens links of an App whose data isn't ordinary only once the person confirmed each, the whole URL shown", async () => {
    const { app, page } = await openedApp(linkedFiles(), { ordinary: false });
    const url = "https://help.example.com/?q=what-the-page-read";

    const checked = await page.channel.check("links", url);
    const clicked = await outcomeOf(
      page.channel.open("links", url, "activation")
    );
    const confirmed = await page.channel.open("links", url, "confirmation");
    const recorded = await linksOpened(app);

    expect({
      checked,
      clicked,
      confirmed: confirmed.url,
      recorded: recorded.map(({ detail }) => detail),
    }).toStrictEqual({
      checked: { url, origin: "https://help.example.com", confirm: true },
      clicked: "link.confirmation_required",
      confirmed: url,
      recorded: [expect.objectContaining({ intent: "confirmation" })],
    });
  });

  it("refuses a person's checks past their burst of requests, before reading anything", async () => {
    const { page } = await openedApp();
    const answers: unknown[] = [];
    // The clock stands still, so no request comes back to the burst while
    // the test sends: on a slow runner, 30 requests take long enough for
    // one to.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    try {
      for (let attempt = 0; attempt < 30; attempt += 1) {
        answers.push(
          // oxlint-disable-next-line no-await-in-loop -- one after another, as a loop in a page sends them
          await outcomeOf(
            page.channel.check("links", "https://help.example.com/")
          )
        );
      }
    } finally {
      vi.useRealTimers();
    }

    expect({
      firstAllowed: answers[0],
      limited: answers.includes("page.rate_limited"),
      lastLimited: answers.at(-1),
    }).toStrictEqual({
      firstAllowed: "opened",
      limited: true,
      lastLimited: "page.rate_limited",
    });
  });
});
