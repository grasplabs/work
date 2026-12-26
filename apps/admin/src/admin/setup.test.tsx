// @vitest-environment happy-dom
import type { ClientHostingView } from "@grasp-os/shared/deployer/hosting";
import type { ClientSetup } from "@grasp-os/shared/deployer/organizations";
import type { ChangePreview } from "@grasp-os/shared/deployer/rollout";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  act,
  answeredAdmin,
  FailedError,
  gridRow,
  openAdmin,
  settle,
  summaryOf,
  until,
} from "../../test/app.tsx";
import type { Answers } from "../../test/app.tsx";
import { FakeLiveSocket } from "../../test/live-socket.ts";

// What an organization's Setup says of its own staff's secrets, its Teams
// bot and how Stephen fares there, and which tab it opens on, as the
// browser shows them from the Setup the Worker answers. What the Worker
// answers is in workerd (test/client-sealed-secrets.test.ts,
// test/client-teams-bot.test.ts); how Stephen fares is what the
// organization's core answers its page (its snapshot's `stephen`); the rest of
// the Setup renders from real answers there (test/setup-page.ts).

const acme = gridRow({ id: "acme", name: "Acme", hostname: "acme.grasp.test" });
const at = new Date();

/** A live company's Setup, running its release, nothing waiting: `overrides` on top. */
const setupOf = (overrides: Partial<ClientSetup> = {}): ClientSetup => ({
  provisioning: {
    clientId: acme.id,
    hostname: acme.hostname,
    client: {
      name: acme.name,
      channel: "stable",
      status: "active",
      createdBy: "ops@grasp.test",
      createdAt: at,
      pinnedReleaseId: null,
    },
    state: { live: true, setup: null, last: { state: "done", step: "route" } },
    stopped: null,
    notStarted: null,
    needsAttention: null,
    phase: "active",
  },
  account: {
    generation: 1,
    rotatedAt: null,
    rotationLiveAt: null,
    configChangedAt: null,
  },
  signIn: null,
  teamsBot: null,
  teamsBotSecretDays: null,
  configPending: false,
  sealedSecrets: [],
  workers: [],
  resources: null,
  releases: [],
  pinChoices: [],
  newestReleaseId: null,
  moreReleases: false,
  target: null,
  targetWaitsForAdmin: false,
  standing: null,
  movingFrom: null,
  readAt: new Date(Date.UTC(2026, 10, 30, 12, 0)),
  maintenance: {
    window: null,
    open: true,
    opensAt: null,
    closesAt: null,
    outsideWindowReleaseId: null,
    secretsBehind: false,
  },
  deploy: null,
  history: [],
  ...overrides,
});

/** Acme's Setup on `tab` (how it stands when none), the Worker answering `setup`, and `more` besides. */
const openSetup = async (
  setup: ClientSetup,
  tab?: string,
  more: Answers = {}
) =>
  await openAdmin(
    `/organizations/acme/setup${tab === undefined ? "" : `?tab=${tab}`}`,
    {
      fetchClientGrid: [acme],
      fetchClientAdmin: answeredAdmin({ client: acme }),
      fetchClientSetup: setup,
      fetchClientHosting: null,
      fetchProvisioningProgress: null,
      fetchClientAiStatus: null,
      ...more,
    }
  );

/** An answer that fails while `failing()` says so, and is `value` after. */
const failingWhile =
  (failing: () => boolean, value: unknown) => (): unknown => {
    if (failing()) {
      throw new FailedError();
    }
    return value;
  };

/** The words of the Setup's part headed `id`; null while it isn't there. */
const partOf = (id: string): string | null =>
  document.querySelector(`section[aria-labelledby="${id}"]`)?.textContent ??
  null;

/** Whether the Setup's part headed `id` shows a value still on its way. */
const waitsIn = (id: string): boolean =>
  document.querySelector(
    `section[aria-labelledby="${id}"] [aria-busy="true"]`
  ) !== null;

/** Presses Try again in the Setup's part headed `id`, and lets the page come to rest. */
const tryAgainIn = async (id: string) => {
  await act(() => {
    [
      ...(document
        .querySelector(`section[aria-labelledby="${id}"]`)
        ?.querySelectorAll("button") ?? []),
    ]
      .find((button) => button.textContent?.trim() === "Try again")
      ?.click();
  });
  await settle();
};

/** The socket the page opened last. */
const socketNow = (): FakeLiveSocket => {
  const socket = FakeLiveSocket.opened.at(-1);
  if (socket === undefined) {
    throw new Error("The page opened no socket");
  }
  return socket;
};

describe("a Setup following what changes", () => {
  it("reads itself again when the admin says something of it or of the platform changed, never of another organization", async () => {
    const { calls } = await openSetup(setupOf());
    const reads = () =>
      calls.filter((call) => call.fn === "fetchClientSetup").length;
    const loaded = reads();
    await act(() => {
      socketNow().open();
    });
    await settle();
    const opened = reads();

    await act(() => {
      socketNow().tell("org:bolt");
    });
    await settle();
    const other = reads();
    await act(() => {
      socketNow().tell("org:acme");
    });
    await settle();
    const own = reads();
    await act(() => {
      socketNow().tell("platform");
    });
    await settle();

    expect({
      firstOpen: opened - loaded,
      other,
      own,
      platform: reads(),
    }).toStrictEqual({
      firstOpen: 1,
      other: opened,
      own: opened + 1,
      platform: opened + 2,
    });
  });

  it("reads once while a burst of changes is told, and once more after", async () => {
    let held: PromiseWithResolvers<null> | undefined;
    const { calls } = await openSetup(setupOf(), undefined, {
      fetchClientSetup: async () => {
        if (held !== undefined) {
          await held.promise;
        }
        return setupOf();
      },
    });
    const reads = () =>
      calls.filter((call) => call.fn === "fetchClientSetup").length;
    await act(() => {
      socketNow().open();
    });
    await settle();
    const opened = reads();
    held = Promise.withResolvers<null>();

    await act(() => {
      for (let each = 0; each < 20; each += 1) {
        socketNow().tell("org:acme");
      }
    });
    const underWay = reads();
    const first = held;
    held = undefined;
    first.resolve(null);
    await settle();

    expect({ underWay, after: reads() }).toStrictEqual({
      underWay: opened + 1,
      after: opened + 2,
    });
  });

  it("opens a dropped socket again unseen, and reads once when it does", async () => {
    const { calls, main } = await openSetup(setupOf());
    const reads = () =>
      calls.filter((call) => call.fn === "fetchClientSetup").length;
    await act(() => {
      socketNow().open();
    });
    await settle();
    const before = reads();

    // Dropped, as when the admin redeploys.
    await act(() => {
      socketNow().close();
    });
    const shownWhileDown = main().includes("Not live just now.");
    await until(() => FakeLiveSocket.opened.length === 2);
    await act(() => {
      socketNow().open();
    });
    await settle();

    expect({
      shownWhileDown,
      reopened: reads() - before,
      shown: main().includes("Not live just now."),
    }).toStrictEqual({ shownWhileDown: false, reopened: 1, shown: false });
  });

  it("says it isn't live while its socket can't open, reads by hand, and reads once it opens", async () => {
    const { calls, main } = await openSetup(setupOf());
    const reads = () =>
      calls.filter((call) => call.fn === "fetchClientSetup").length;

    // Refused before it ever opened.
    await act(() => {
      socketNow().close();
    });
    const down = main().includes("Not live just now.");
    const beforeHand = reads();
    await act(() => {
      [...document.querySelectorAll("main button")]
        .find((button) => button.textContent?.includes("Refresh workspace"))
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await settle();
    const byHand = reads();
    await until(() => FakeLiveSocket.opened.length === 2);
    await act(() => {
      socketNow().open();
    });
    await settle();

    expect({
      down,
      byHand: byHand - beforeHand,
      opened: reads() - byHand,
      liveAgain: main().includes("Not live just now."),
    }).toStrictEqual({ down: true, byHand: 1, opened: 1, liveAgain: false });
  });

  it("reads nothing while the tab is hidden, and once when it is seen again", async () => {
    const { calls } = await openSetup(setupOf());
    const reads = () =>
      calls.filter((call) => call.fn === "fetchClientSetup").length;
    await act(() => {
      socketNow().open();
    });
    await settle();
    const before = reads();
    let visibility: DocumentVisibilityState = "hidden";
    const shown = vi
      .spyOn(document, "visibilityState", "get")
      .mockImplementation(() => visibility);

    await act(() => {
      socketNow().tell("org:acme");
      socketNow().tell("org:acme");
    });
    await settle();
    const hidden = reads() - before;
    visibility = "visible";
    await act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await settle();
    shown.mockRestore();

    expect({ hidden, seen: reads() - before }).toStrictEqual({
      hidden: 0,
      seen: 1,
    });
  });

  it("waits to read what was told during a read until the tab is seen, when it was hidden meanwhile", async () => {
    let held: PromiseWithResolvers<null> | undefined;
    const { calls } = await openSetup(setupOf(), undefined, {
      fetchClientSetup: async () => {
        if (held !== undefined) {
          await held.promise;
        }
        return setupOf();
      },
    });
    const reads = () =>
      calls.filter((call) => call.fn === "fetchClientSetup").length;
    await act(() => {
      socketNow().open();
    });
    await settle();
    const before = reads();
    held = Promise.withResolvers<null>();
    await act(() => {
      socketNow().tell("org:acme");
      socketNow().tell("org:acme");
    });
    let visibility: DocumentVisibilityState = "hidden";
    const shown = vi
      .spyOn(document, "visibilityState", "get")
      .mockImplementation(() => visibility);

    const first = held;
    held = undefined;
    first.resolve(null);
    await settle();
    const hidden = reads() - before;
    visibility = "visible";
    await act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await settle();
    shown.mockRestore();

    expect({ hidden, seen: reads() - before }).toStrictEqual({
      hidden: 1,
      seen: 2,
    });
  });
});

describe("a Setup one of whose reads fails", () => {
  it("shows how it stands while its steps can't be read, saying so where they would be, until Try again reads them", async () => {
    let failing = true;
    await openSetup(setupOf(), undefined, {
      fetchProvisioningProgress: failingWhile(() => failing, null),
    });
    const unread = {
      stands: partOf("stands")?.includes("Health"),
      setUp: partOf("stands")?.includes("Provisioning"),
      steps: partOf("steps")?.includes("This didn’t load"),
    };

    failing = false;
    await tryAgainIn("steps");

    expect({
      unread,
      setUp: partOf("stands")?.includes("ProvisioningEvery step done"),
      steps: partOf("steps"),
    }).toStrictEqual({
      unread: { stands: true, setUp: false, steps: true },
      setUp: true,
      steps: null,
    });
  });

  it("shows its settings while where it is hosted can't be read, saying so in that part", async () => {
    const { main } = await openSetup(setupOf(), "settings", {
      fetchClientHosting: () => {
        throw new FailedError();
      },
    });

    expect({
      signIn: partOf("sign-in") !== null,
      hosting: partOf("hosting")?.includes("This didn’t load"),
      failed: main().includes("This couldn’t be shown"),
    }).toStrictEqual({ signIn: true, hosting: true, failed: false });
  });

  it("keeps its tabs while the Setup itself can't be read, saying so in their place, and shows it once Try again reads it", async () => {
    let failing = true;
    const { main } = await openSetup(setupOf(), undefined, {
      fetchClientSetup: failingWhile(() => failing, setupOf()),
    });
    const unread = {
      tabs: main().includes("History"),
      said: main().includes("This didn’t load"),
    };

    failing = false;
    await act(() => {
      [...document.querySelectorAll("main button")]
        .find((button) => button.textContent?.trim() === "Try again")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await settle();

    expect({ unread, stands: partOf("stands") !== null }).toStrictEqual({
      unread: { tabs: true, said: true },
      stands: true,
    });
  });
});

/** A quiet day for Stephen: no signal over its bar. */
/** How Stephen fared over a quiet day, as Acme's core counts it in its snapshot. */
const quiet = {
  hours: 24,
  refused: 2,
  answered: 40,
  failed: 1,
  busy: 0,
  sendFailed: 0,
  uninstalled: 0,
  p50Ms: 4000,
  p90Ms: 8000,
};

/** Acme's Setup, its core answering its page that Stephen fared as `stephen`. */
const openWithStephen = async (stephen: typeof quiet) => {
  const answered = answeredAdmin({ client: acme });
  return await openSetup(setupOf(), undefined, {
    fetchClientAdmin: {
      ...answered,
      snapshot: { ...answered.snapshot, stephen },
    },
  });
};

const bot = {
  appId: "00000000-0000-4000-8000-000000000001",
  tenantId: "00000000-0000-4000-8000-000000000002",
  secretExpiresOn: "2027-01-01",
};

describe("an organization being taken back", () => {
  /**
   * Its hosting while its take-back's run hasn't started: the change its
   * claim started, going from no step, its run gone.
   */
  const hosting: ClientHostingView = {
    clientId: acme.id,
    hosting: { hosting: "grasp_cloud", jurisdiction: "eu" },
    placement: {
      destinationId: "wfp-test",
      placedBy: "ops@grasp.test",
      placedAt: at,
    },
    destinationId: "wfp-test",
    state: {
      live: false,
      setup: "returning",
      last: { state: "running", step: null },
    },
    offboardedAt: null,
    operation: {
      releaseId: "26.11.38",
      previousReleaseId: null,
      error: null,
      startedBy: "ops@grasp.test",
      updatedAt: at,
    },
    suggestedReleaseId: "26.11.38",
    notStarted: null,
    // As the deployer answers it once its claim's minute passed with no run.
    run: "gone",
    going: false,
  };

  /** Acme provisioning again after it was live (`returning`), its steps at `state`, on `tab`. */
  const takenBack = async (
    state: "working" | "needs_attention",
    tab?: string
  ) => {
    const setup = setupOf({
      releases: [{ id: "26.11.38", notes: "", builtAt: at }],
      workers: [
        {
          worker: "core",
          scriptName: "grasp-acme-core",
          releaseId: "26.11.38",
          versionId: null,
          deployedAt: null,
        },
      ],
    });
    return await openSetup(
      {
        ...setup,
        provisioning: {
          ...setup.provisioning,
          client: { ...setup.provisioning.client, status: "provisioning" },
          state: {
            live: false,
            setup: "returning",
            last: {
              state: state === "working" ? "running" : "failed",
              step: "resources",
            },
          },
          phase: state === "working" ? "provisioning" : "failed",
        },
      },
      tab,
      {
        fetchClientHosting: hosting,
        fetchProvisioningProgress: {
          hosting: "grasp_cloud",
          hostname: acme.hostname,
          returning: true,
          lines: [],
          state,
          notice: null,
          code: null,
          startedAt: at,
          readyAt: null,
          admins: [],
        },
      }
    );
  };

  it("says it's being taken back, not set up, while that goes on, and when it stopped", async () => {
    const goingPage = await takenBack("working");
    const going = goingPage.main();
    const stoppedPage = await takenBack("needs_attention");
    const stopped = stoppedPage.main();

    expect({
      going: {
        standing: going.includes("Restoring"),
        headline: going.includes("Restoring organization ("),
        setUp:
          going.includes("Provisioning") ||
          going.includes(`Setting up ${acme.hostname}`),
      },
      stopped: {
        headline: stopped.includes("Setup stopped: needs attention"),
        setUp: stopped.includes("Provisioning"),
      },
    }).toStrictEqual({
      going: { standing: true, headline: true, setUp: false },
      stopped: { headline: true, setUp: false },
    });
  });

  it("states nothing of what ran before: no release, last deploy, setting up or Workers of it", async () => {
    await takenBack("needs_attention");
    const stands = partOf("stands") ?? "";

    expect({
      release: stands.includes("Release"),
      lastDeploy: stands.includes("Last deploy"),
      setUp: stands.includes("Provisioning"),
      workers: partOf("workers"),
      address: stands.includes("Address"),
    }).toStrictEqual({
      release: false,
      lastDeploy: false,
      setUp: false,
      workers: null,
      address: true,
    });
  });

  it("says on Releases that it runs nothing yet: no release marked as run, and no last deploy from before", async () => {
    await takenBack("working", "releases");
    const where = partOf("where") ?? "";

    expect({
      runsNow: where.includes(
        "Running nowNothing running yet: organization is being restored"
      ),
      lastDeploy: where.includes("Last deploy"),
      runsThis: partOf("recent")?.includes("Running"),
    }).toStrictEqual({ runsNow: true, lastDeploy: false, runsThis: false });
  });

  const offboardingSays = async (state: ClientHostingView["state"]) => {
    await openSetup(setupOf(), "settings", {
      fetchClientHosting: { ...hosting, state },
    });
    return partOf("hosting") ?? "";
  };

  it("promises a take-back when offboarding only one that went live", async () => {
    const live = await offboardingSays({
      live: true,
      setup: null,
      last: { state: "done", step: "route" },
    });
    const neverLive = await offboardingSays({
      live: false,
      setup: "first",
      last: { state: "failed", step: "core" },
    });

    expect({
      live: live.includes("until then it can be taken back"),
      neverLive: neverLive.includes("taken back"),
      neverLiveKept: neverLive.includes(
        "Only its data stays stored, which still costs a little, for 90 days. After that,"
      ),
    }).toStrictEqual({ live: true, neverLive: false, neverLiveKept: true });
  });

  it("offers Retry now in its hosting while its take-back's run hasn't started", async () => {
    await takenBack("needs_attention", "settings");
    const shown = partOf("hosting") ?? "";

    expect({
      retry: shown.includes("Retry now"),
      status: shown.includes("Statusrunning"),
    }).toStrictEqual({ retry: true, status: true });
  });
});

const withDays = async (days: number) => {
  const { main } = await openSetup(
    setupOf({ teamsBot: bot, teamsBotSecretDays: days })
  );
  return main();
};

describe("an organization's Setup", () => {
  it("opens on how it stands for a tab it doesn't have", async () => {
    const { container } = await openSetup(setupOf(), "nothing");

    expect(
      container.querySelector('section[aria-labelledby="stands"]')
    ).not.toBeNull();
  });

  it("says in its hosting why its operation stopped: the code it recorded and what that means", async () => {
    // A live client's release stopped by a database that isn't its own,
    // as the deployer's release tests stop it
    // (deployer's client-provision-releases.test.ts).
    const hosting: ClientHostingView = {
      clientId: acme.id,
      hosting: { hosting: "grasp_cloud", jurisdiction: "eu" },
      placement: {
        destinationId: "wfp-test",
        placedBy: "ops@grasp.test",
        placedAt: at,
      },
      destinationId: "wfp-test",
      state: {
        live: true,
        setup: null,
        last: { state: "failed", step: "resources" },
      },
      offboardedAt: null,
      operation: {
        releaseId: "26.11.39",
        previousReleaseId: "26.11.38",
        error: "foreign_resource",
        startedBy: "ops@grasp.test",
        updatedAt: at,
      },
      suggestedReleaseId: null,
      notStarted: null,
      run: null,
      going: false,
    };
    await openSetup(setupOf(), "settings", { fetchClientHosting: hosting });
    const shown = partOf("hosting") ?? "";

    expect({
      code: shown.includes("foreign_resource"),
      words: [
        "A database or other resource the release needs is missing from the client",
        "made again under its name, or another client",
        "look in the account before releasing again",
      ].map((words) => shown.includes(words)),
    }).toStrictEqual({ code: true, words: [true, true, true] });
  });

  it("names what didn't answer its health check in what needs a look, as its steps say it, and says what the code means while its steps can't be read", async () => {
    // A company being set up whose operation stopped at its health check,
    // a database of its release not answering, as the deployer's probe
    // words it (deployer's hosting/probe.ts) and its steps say it.
    const named =
      "The database DB didn't answer the health check after the deploy.";
    const setup = setupOf();
    const stopped = setupOf({
      provisioning: {
        ...setup.provisioning,
        client: { ...setup.provisioning.client, status: "provisioning" },
        state: {
          live: false,
          setup: "first",
          last: { state: "failed", step: "probe" },
        },
        stopped: { step: "probe", error: "probe_binding_unanswered" },
        phase: "failed",
      },
    });
    const steps = {
      hosting: "grasp_cloud",
      hostname: acme.hostname,
      returning: false,
      lines: [],
      state: "needs_attention",
      notice: named,
      code: "probe_binding_unanswered",
      startedAt: at,
      readyAt: null,
      admins: [],
    };
    await openSetup(stopped, undefined, { fetchProvisioningProgress: steps });
    const read = partOf("needs") ?? "";
    await openSetup(stopped, undefined, {
      fetchProvisioningProgress: () => {
        throw new FailedError();
      },
    });
    const unread = partOf("needs") ?? "";

    expect({
      read: {
        named: read.includes(named),
        generic: read.includes("One of the databases"),
      },
      unread: {
        named: unread.includes(named),
        generic: unread.includes("One of the databases"),
      },
    }).toStrictEqual({
      read: { named: true, generic: false },
      unread: { named: false, generic: true },
    });
  });

  it("shows who set its Teams bot's secret and when, and nothing else of it", async () => {
    const { main } = await openSetup(
      setupOf({
        sealedSecrets: [
          { name: "TEAMS_BOT_SECRET", setBy: "ops@grasp.test", setAt: at },
        ],
      }),
      "settings"
    );

    expect(main()).toContain("by ops@grasp.test");
  });

  it("sets up its Slack app from a manifest that sends to its own core, showing its bot token as set", async () => {
    const { main } = await openSetup(
      setupOf({
        sealedSecrets: [
          { name: "SLACK_BOT_TOKEN", setBy: "ops@grasp.test", setAt: at },
        ],
      }),
      "settings"
    );

    expect({
      requestUrl: main().includes("https://acme.grasp.test/api/channels/slack"),
      shown: main().includes("Bot token"),
    }).toStrictEqual({ requestUrl: true, shown: true });
  });

  it("says its bot's secret needs replacing once it's within a month of expiring, or has expired", async () => {
    const far = await withDays(90);
    const soon = await withDays(20);
    const expired = await withDays(-1);

    expect({
      far: far.includes("Teams bot client secret"),
      soon: soon.includes("Teams bot client secret expires in 20 days."),
      expired: expired.includes(
        "Teams bot client secret has expired. Stephen cannot answer in Teams."
      ),
    }).toStrictEqual({ far: false, soon: true, expired: true });
  });

  it("keeps what staff did while its core was still asked, and reads its live numbers once, as the answer comes", async () => {
    const answer = Promise.withResolvers<null>();
    const answered = answeredAdmin({ client: acme });
    const page = await openAdmin(
      "/organizations/acme/setup",
      {
        fetchClientGrid: [acme],
        fetchClientAdmin: async () => {
          await answer.promise;
          return {
            ...answered,
            snapshot: {
              ...answered.snapshot,
              stephen: { ...quiet, failed: 10 },
            },
          };
        },
        fetchClientSetup: setupOf({
          workers: [
            {
              worker: "core",
              scriptName: "grasp-acme-core",
              releaseId: "26.11.38",
              versionId: null,
              deployedAt: null,
            },
          ],
        }),
        fetchClientHosting: null,
        fetchProvisioningProgress: null,
        fetchClientAiStatus: null,
        fetchClientLive: null,
        fetchDrift: {
          clientId: acme.id,
          intendedRelease: null,
          state: "in_sync",
          workers: [],
          sharedSecretsCurrent: true,
        },
      },
      { rest: false }
    );
    await until(() => page.main().includes("Check live versions"));
    const healthWhileAsked = {
      waits: waitsIn("stands"),
      said: ["Healthy", "Needs attention"].map((words) =>
        partOf("stands")?.includes(words)
      ),
    };

    // Staff read what runs before its core answered the page.
    await act(() => {
      [...page.container.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === "Check live versions")
        ?.click();
    });
    await until(() => page.main().includes("In sync"));
    answer.resolve(null);
    await settle();

    expect({
      kept: page.main().includes("In sync: running the deployed version"),
      liveReads: page.calls.filter(({ fn }) => fn === "fetchClientLive").length,
      stephen: page
        .main()
        .includes("One Stephen health signal is above threshold"),
      // Waiting, never Healthy, while its core is asked; then Needs attention.
      healthWhileAsked,
      health: partOf("stands")?.includes("Needs attention"),
    }).toStrictEqual({
      kept: true,
      liveReads: 1,
      stephen: true,
      healthWhileAsked: { waits: true, said: [false, false] },
      health: true,
    });
  });

  it("keeps what staff type in its settings while its core is still asked, as the answer comes", async () => {
    const answer = Promise.withResolvers<null>();
    const answered = answeredAdmin({ client: acme });
    const page = await openAdmin(
      "/organizations/acme/setup?tab=settings",
      {
        fetchClientGrid: [acme],
        fetchClientAdmin: async () => {
          await answer.promise;
          return answered;
        },
        fetchClientSetup: setupOf(),
        fetchClientHosting: null,
        fetchProvisioningProgress: null,
        fetchClientAiStatus: null,
      },
      { rest: false }
    );
    const field = () =>
      page.container.querySelector<HTMLInputElement>(
        'input[name="entraTenantId"]'
      );
    await until(() => field() !== null);
    await act(() => {
      const input = field();
      if (input !== null) {
        Reflect.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )?.set?.call(input, "typed-before-the-answer");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    const asked = page.calls.filter(
      ({ fn }) => fn === "fetchClientAdmin"
    ).length;
    // What only its core's answer says: when it was read.
    const readBefore = page.main().includes("Read just now.");
    answer.resolve(null);
    await settle();

    expect({
      askedBeforeTyping: asked > 0,
      read: [readBefore, page.main().includes("Read just now.")],
      kept: field()?.value,
    }).toStrictEqual({
      askedBeforeTyping: true,
      read: [false, true],
      kept: "typed-before-the-answer",
    });
  });

  it("says Stephen's numbers can't be read while its core doesn't answer or refuses the read, and waits for them while it's asked", async () => {
    const answer = Promise.withResolvers<null>();
    const opened = await openAdmin(
      "/organizations/acme/setup",
      {
        fetchClientGrid: [acme],
        fetchClientAdmin: async () => {
          await answer.promise;
          return answeredAdmin({ client: acme });
        },
        fetchClientSetup: setupOf(),
        fetchClientHosting: null,
        fetchProvisioningProgress: null,
        fetchClientAiStatus: null,
      },
      { rest: false }
    );
    await until(() => opened.main().includes("Deployment status"));
    const whileAsked = {
      waits: waitsIn("stephen"),
      unread: partOf("stephen")?.includes(
        "Stephen metrics cannot be read right now."
      ),
    };
    answer.resolve(null);
    await settle();
    const unreachable = async (error: "timeout" | "refused") => {
      await openSetup(setupOf(), undefined, {
        fetchClientAdmin: { client: acme, state: "unreachable", error },
      });
      return { stephen: partOf("stephen"), stands: partOf("stands") };
    };
    const timedOut = await unreachable("timeout");
    const refused = await unreachable("refused");

    const unread = "Stephen metrics cannot be read right now.";
    expect({
      whileAsked,
      timedOut: timedOut.stephen?.includes(unread),
      refused: refused.stephen?.includes(unread),
      // Health says what the admin itself knows: its Stephen group says what can't be read.
      health: [timedOut, refused].map(({ stands }) =>
        stands?.includes("Healthy")
      ),
    }).toStrictEqual({
      whileAsked: { waits: true, unread: false },
      timedOut: true,
      refused: true,
      health: [true, true],
    });
  });

  it("says a signal of Stephen's is over its bar while its core counts it so, and nothing on a quiet day", async () => {
    const over = await openWithStephen({ ...quiet, failed: 10 });
    const whileOver = over.main();
    const calm = await openWithStephen(quiet);

    expect({
      whileOver: whileOver.includes(
        "One Stephen health signal is above threshold"
      ),
      counts: whileOver.includes("Over the last 24 hours."),
      calm: calm.main().includes("above threshold."),
    }).toStrictEqual({ whileOver: true, counts: true, calm: false });
  });
});

describe("an organization's background jobs", () => {
  it("need a look in its Setup, each by name, while its core says they don't do their work", async () => {
    const answered = answeredAdmin({ client: acme });
    const open = async (
      failingJobs: typeof answered.snapshot.failingJobs
    ): Promise<string> => {
      const opened = await openSetup(setupOf(), undefined, {
        fetchClientAdmin: {
          ...answered,
          snapshot: { ...answered.snapshot, failingJobs },
        },
      });
      return opened.main();
    };
    const failing = await open([{ name: "members.erasures", failures: 7 }]);
    const working = await open([]);

    const line =
      "A background job isn’t doing its work: members.erasures (7 failures in a row).";
    expect({
      failing: [failing.includes(line), failing.includes("Needs attention")],
      working: [working.includes(line), working.includes("Healthy")],
    }).toStrictEqual({ failing: [true, true], working: [false, true] });
  });

  it("need a look from its summary alone, never named, while its core refuses Grasp's staff the rest", async () => {
    const summary = summaryOf(answeredAdmin({ client: acme }), [
      { kind: "jobs", count: 1 },
    ]);
    const { main } = await openSetup(setupOf(), undefined, {
      fetchClientSummaries: [summary],
      fetchClientAdmin: {
        client: acme,
        state: "unreachable",
        error: "refused",
      },
    });

    expect([
      main().includes("Background jobs aren’t doing their work."),
      main().includes("Needs attention"),
    ]).toStrictEqual([true, true]);
  });

  it("never keep its Setup waiting for the summaries, which ask every organization's core", async () => {
    const never = Promise.withResolvers<never>();
    const { main } = await openAdmin(
      "/organizations/acme/setup",
      {
        fetchClientGrid: [acme],
        fetchClientSummaries: async () => await never.promise,
        fetchClientAdmin: answeredAdmin({ client: acme }),
        fetchClientSetup: setupOf(),
        fetchClientHosting: null,
        fetchProvisioningProgress: null,
        fetchClientAiStatus: null,
      },
      { rest: false }
    );
    await until(() => main().includes("Deployment status"));

    expect(main()).toContain("Healthy");
  });
});

/** Acme's Releases tab on Stable, the Worker answering each change; what it sent, by function. */
const openReleasesOnStable = async (preview: ChangePreview) => {
  const page = await openAdmin("/organizations/acme/setup?tab=releases", {
    fetchClientGrid: [acme],
    fetchClientAdmin: answeredAdmin({ client: acme }),
    fetchClientSetup: setupOf({
      pinChoices: [
        { id: "26.11.38", notes: "fix(web): the sidebar keeps its width" },
      ],
    }),
    fetchClientHosting: null,
    fetchProvisioningProgress: null,
    fetchClientAiStatus: null,
    previewChangeFn: preview,
    pinClientFn: { done: true, refused: null },
    setChannelFn: { done: true, refused: null },
  });
  const sent = (fn: string) =>
    page.calls.filter((call) => call.fn === fn).map((call) => call.data);
  return { ...page, sent };
};

/** The button named `name` (its words) in `root`. */
const buttonIn = (root: Element | Document, name: string) =>
  [...root.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === name
  );

/** Presses `name` in what `root` gives, once it is there. */
const press = async (root: () => Element | Document, name: string) => {
  await until(() => buttonIn(root(), name) !== undefined);
  await act(() => {
    buttonIn(root(), name)?.click();
  });
  await settle();
};

/** The dialog open now. */
const dialogNow = () => document.querySelector('[role="dialog"]');

/** The confirming dialog open now. */
const askedNow = () => document.querySelector('[role="alertdialog"]');

/** Opens the choice named `label` (its button says "Label: chosen") and chooses `option`. */
const choose = async (label: string, option: string) => {
  const trigger = () =>
    [...document.querySelectorAll("button")].find(
      (button) =>
        button.getAttribute("aria-label")?.startsWith(`${label}: `) === true
    );
  await until(() => trigger() !== undefined);
  await act(() => {
    trigger()?.click();
  });
  const item = () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
      (each) => each.textContent?.trim() === option
    );
  await until(() => item() !== undefined);
  await act(() => {
    item()?.click();
  });
  await settle();
};

describe("a change to an organization on Stable", () => {
  it("pins it only once staff confirm, saying what the pin does and that the release never reached Beta", async () => {
    const page = await openReleasesOnStable({
      change: { action: "client.pin", clientId: "acme", releaseId: "26.11.38" },
      channel: "stable",
      organization: "Acme",
      pinnedReleaseId: null,
      fromReleaseId: "26.11.40",
      reach: 1,
      releaseId: "26.11.38",
      changes: {
        direction: "removes",
        since: "26.11.38",
        commits: [
          {
            commit: "a".repeat(40),
            subject: "feat(chat): search every conversation",
          },
        ],
        complete: true,
      },
      cautions: [{ kind: "goes_back" }, { kind: "not_on_beta" }],
      estimate: null,
    });
    await press(() => page.container, "Pin");
    await until(() =>
      (dialogNow()?.textContent ?? "").includes("What it does")
    );
    const words = dialogNow()?.textContent ?? "";
    await press(() => dialogNow() ?? document, "Pin Acme");
    await until(() => page.sent("pinClientFn").length > 0);

    expect({
      title: words.includes("Pin Acme to 26.11.38?"),
      does: words.includes(
        "Acme gets 26.11.38 and stays on it: new releases skip it until someone unpins it."
      ),
      takes: words.includes("This takes away what came after 26.11.38:"),
      stop: words.includes(
        "This goes back to an older release than the one that runs now. 26.11.38 never reached Beta: no organization there ran it first."
      ),
      pinned: page.sent("pinClientFn"),
    }).toStrictEqual({
      title: true,
      does: true,
      takes: true,
      stop: true,
      // From the channel and pin the dialog showed.
      pinned: [
        {
          clientId: "acme",
          releaseId: "26.11.38",
          fromChannel: "stable",
          fromPinnedReleaseId: null,
          fromRunningReleaseId: "26.11.40",
        },
      ],
    });
  });

  it("moves it off Stable only once staff confirm, naming both channels", async () => {
    const page = await openReleasesOnStable({
      change: { action: "client.channel", clientId: "acme", channel: "beta" },
      channel: "stable",
      organization: "Acme",
      pinnedReleaseId: null,
      fromReleaseId: "26.11.40",
      reach: 1,
      releaseId: "26.11.41",
      changes: {
        direction: "adds",
        since: "26.11.40",
        commits: [
          {
            commit: "a".repeat(40),
            subject: "feat(workflows): run on a schedule",
          },
        ],
        complete: true,
      },
      cautions: [],
      estimate: null,
    });
    await choose("Channel", "Beta");
    await press(() => page.container, "Save channel");
    await until(() =>
      (dialogNow()?.textContent ?? "").includes("What it does")
    );
    const words = dialogNow()?.textContent ?? "";
    await press(() => dialogNow() ?? document, "Move Acme");
    await until(() => page.sent("setChannelFn").length > 0);

    expect({
      title: words.includes("Move Acme from Stable to Beta?"),
      does: words.includes(
        "Acme follows Beta from now on, and gets Beta's 26.11.41 now."
      ),
      moved: page.sent("setChannelFn"),
    }).toStrictEqual({
      title: true,
      does: true,
      moved: [
        {
          clientId: "acme",
          channel: "beta",
          fromChannel: "stable",
          fromPinnedReleaseId: null,
          fromRunningReleaseId: "26.11.40",
        },
      ],
    });
  });
});

/** Weeknights from 22:00 to 02:00 the next day, in Amsterdam. */
const weeknights = {
  days: ["mon", "tue", "wed", "thu", "fri"],
  from: "22:00",
  to: "02:00",
  timeZone: "Europe/Amsterdam",
} satisfies ClientSetup["maintenance"]["window"];

/** Acme's Releases tab, its maintenance window as `maintenance` has it, and what it sent, by function. */
const openReleases = async (
  maintenance: ClientSetup["maintenance"],
  overrides: Partial<ClientSetup> = {}
) => {
  const page = await openAdmin("/organizations/acme/setup?tab=releases", {
    fetchClientGrid: [acme],
    fetchClientAdmin: answeredAdmin({ client: acme }),
    fetchClientSetup: setupOf({ maintenance, ...overrides }),
    fetchClientHosting: null,
    fetchProvisioningProgress: null,
    fetchClientAiStatus: null,
    setWindowFn: { done: true, refused: null },
    deployOutsideWindowFn: { done: true, refused: null },
  });
  const part = () =>
    page.container.querySelector('section[aria-labelledby="window"]') ??
    page.container;
  const sent = (fn: string) =>
    page.calls.filter((call) => call.fn === fn).map((call) => call.data);
  return { ...page, part, sent };
};

describe("an organization's maintenance window", () => {
  it("says it takes new releases at any time without one, and sets weeknights with one choice, saying what was chosen", async () => {
    const page = await openReleases({
      window: null,
      open: true,
      opensAt: null,
      closesAt: null,
      outsideWindowReleaseId: null,
      secretsBehind: false,
    });
    const shown = page.part().textContent ?? "";
    await press(page.part, "Set a window");
    await act(() => {
      const [, weeknightsChoice] = page
        .part()
        .querySelectorAll<HTMLElement>('[role="radio"]');
      weeknightsChoice?.click();
    });
    await settle();
    const preview = page.part().textContent ?? "";
    await press(page.part, "Save");
    await until(() => page.sent("setWindowFn").length > 0);
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

    expect({
      any: shown.includes("Deploys new releases at any time."),
      remove: buttonIn(page.part(), "Remove") === undefined,
      preview: preview.includes(
        "New releases deploy Monday to Friday, from 22:00 to 02:00 the next morning"
      ),
      sent: page.sent("setWindowFn"),
    }).toStrictEqual({
      any: true,
      remove: true,
      preview: true,
      sent: [{ clientId: "acme", window: { ...weeknights, timeZone: zone } }],
    });
  });

  it("says when its closed window next opens by the company's clock, offers the waiting release now anyway once staff confirm, and removes the window", async () => {
    const page = await openReleases(
      {
        window: weeknights,
        open: false,
        opensAt: new Date(Date.UTC(2026, 10, 30, 21, 0)),
        closesAt: new Date(Date.UTC(2026, 11, 1, 1, 0)),
        outsideWindowReleaseId: null,
        secretsBehind: false,
      },
      { target: "26.11.40" }
    );
    const shown = page.part().textContent ?? "";
    await press(page.part, "Deploy outside window");
    const asked =
      document.querySelector('[role="alertdialog"]')?.textContent ?? "";
    await press(
      () => document.querySelector('[role="alertdialog"]') ?? document,
      "Deploy now"
    );
    await until(() => page.sent("deployOutsideWindowFn").length > 0);
    await press(page.part, "Remove");
    const removing = askedNow()?.textContent ?? "";
    const beforeConfirming = page.sent("setWindowFn").length;
    await press(() => askedNow() ?? document, "Remove window");
    await until(() => page.sent("setWindowFn").length > 0);

    expect({
      sentence: shown.includes(
        "Deploys new releases Monday to Friday, from 22:00 to 02:00 the next morning, Amsterdam time. Next window opens Monday at 22:00 (in"
      ),
      waiting: shown.includes(
        "Release 26.11.40 is waiting for this maintenance window."
      ),
      asked: asked.includes("Deploy 26.11.40 to Acme now?"),
      recorded: asked.includes("Your name will be recorded in the audit log."),
      deployed: page.sent("deployOutsideWindowFn"),
      // Asked first, saying what it takes releases at from now on.
      removing: removing.includes(
        "Acme will deploy new releases at any time, including during work hours."
      ),
      beforeConfirming,
      removed: page.sent("setWindowFn"),
    }).toStrictEqual({
      sentence: true,
      waiting: true,
      asked: true,
      recorded: true,
      deployed: [{ clientId: "acme", releaseId: "26.11.40" }],
      removing: true,
      beforeConfirming: 0,
      removed: [{ clientId: "acme", window: null }],
    });
  });

  it("says when staff let the waiting release through, and offers no second time", async () => {
    const page = await openReleases(
      {
        window: weeknights,
        open: false,
        opensAt: new Date(Date.UTC(2026, 10, 30, 21, 0)),
        closesAt: new Date(Date.UTC(2026, 11, 1, 1, 0)),
        outsideWindowReleaseId: "26.11.40",
        secretsBehind: false,
      },
      { target: "26.11.40" }
    );

    expect({
      through: (page.part().textContent ?? "").includes(
        "26.11.40 is cleared to deploy now outside the maintenance window."
      ),
      again: buttonIn(page.part(), "Deploy outside window") === undefined,
    }).toStrictEqual({ through: true, again: true });
  });

  it("offers new shared secrets that wait for the window now anyway, for an organization on its release already", async () => {
    const page = await openReleases(
      {
        window: weeknights,
        open: false,
        opensAt: new Date(Date.UTC(2026, 10, 30, 21, 0)),
        closesAt: new Date(Date.UTC(2026, 11, 1, 1, 0)),
        outsideWindowReleaseId: null,
        secretsBehind: true,
      },
      {
        target: "26.11.40",
        workers: [
          {
            worker: "core",
            scriptName: "acme-core",
            releaseId: "26.11.40",
            versionId: "v1",
            deployedAt: new Date(Date.UTC(2026, 10, 29, 9, 0)),
          },
        ],
      }
    );
    const shown = page.part().textContent ?? "";
    await press(page.part, "Deploy outside window");
    const asked =
      document.querySelector('[role="alertdialog"]')?.textContent ?? "";

    expect({
      waiting: shown.includes(
        "New shared secrets for 26.11.40 are waiting for this maintenance window."
      ),
      asked: asked.includes(
        "Deploy new shared secrets for 26.11.40 to Acme now?"
      ),
    }).toStrictEqual({ waiting: true, asked: true });
  });

  it("asks for a window of an hour or more, and saves none shorter", async () => {
    const page = await openReleases({
      window: null,
      open: true,
      opensAt: null,
      closesAt: null,
      outsideWindowReleaseId: null,
      secretsBehind: false,
    });
    await press(page.part, "Set a window");
    await act(() => {
      const choices = page
        .part()
        .querySelectorAll<HTMLElement>('[role="radio"]');
      choices[3]?.click();
    });
    await settle();
    const [, closes] = page
      .part()
      .querySelectorAll<HTMLInputElement>('input[type="time"]');
    await act(() => {
      if (closes !== undefined) {
        // As typing does: React reads the value the input event carries.
        Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          "value"
        )?.set?.call(closes, "22:30");
        closes.dispatchEvent(new window.Event("input", { bubbles: true }));
      }
    });
    await settle();
    const save = buttonIn(page.part(), "Save");

    expect({
      said: (page.part().textContent ?? "").includes(
        "A maintenance window must stay open for at least one hour so releases can deploy each week. Make the window longer."
      ),
      saveOff: save?.disabled,
    }).toStrictEqual({ said: true, saveOff: true });
  });

  it("says when its window really closes, by its own clock: 04:00 on the night the clocks go back, for a window set to close at 05:00", async () => {
    const page = await openReleases({
      window: {
        days: ["sun"],
        from: "01:00",
        to: "05:00",
        timeZone: "Europe/Amsterdam",
      },
      open: true,
      opensAt: new Date(Date.UTC(2026, 10, 1, 0, 0)),
      // As the Worker reads it (`windowClosing`), four hours after 01:00
      // summer time.
      closesAt: new Date(Date.UTC(2026, 9, 25, 3, 0)),
      outsideWindowReleaseId: null,
      secretsBehind: false,
    });

    expect(page.part().textContent ?? "").toContain(
      "The window is open now, until 04:00."
    );
  });
});

describe("where an organization's release stands", () => {
  it("while a deploy is checked, says it still runs the release before, and where the deploy is", async () => {
    const page = await openReleases(
      {
        window: null,
        open: true,
        opensAt: null,
        closesAt: null,
        outsideWindowReleaseId: null,
        secretsBehind: false,
      },
      {
        target: "26.11.40",
        // Cloudflare already serves the new version while it is checked.
        workers: [
          {
            worker: "core",
            scriptName: "acme-core",
            releaseId: "26.11.40",
            versionId: "v2",
            deployedAt: at,
          },
        ],
        deploy: {
          releaseId: "26.11.40",
          status: "deploying",
          error: null,
          startedAt: at,
        },
        movingFrom: "26.11.39",
        standing: {
          id: "acme",
          name: "Acme",
          state: "deploying",
          windowOpensAt: null,
          place: null,
          late: null,
          held: false,
          step: "probe",
          since: new Date(Date.UTC(2026, 10, 30, 10, 31)),
          reason: null,
          running: "26.11.39",
          pinnedReleaseId: null,
          error: null,
          retrying: null,
        },
      }
    );
    const words = page.main();

    expect({
      runs: words.includes("Running now26.11.39"),
      should: words.includes("Target release26.11.40"),
      where: words.includes(
        "Rollout statusDeploying: checking it works, since 10:31 UTC"
      ),
    }).toStrictEqual({ runs: true, should: true, where: true });
  });

  it("says once, under where it is, that it waits for the admin to be updated, marking the release it should run, and nothing of it once it doesn't", async () => {
    const sentence = "Waits for the admin to be updated.";
    const shown = async (targetWaitsForAdmin: boolean) => {
      const page = await openReleases(
        {
          window: null,
          open: true,
          opensAt: null,
          closesAt: null,
          outsideWindowReleaseId: null,
          secretsBehind: false,
        },
        {
          target: "26.11.40",
          targetWaitsForAdmin,
          standing: {
            id: "acme",
            name: "Acme",
            state: "waiting",
            windowOpensAt: null,
            place: null,
            late: null,
            held: false,
            step: null,
            since: null,
            reason: null,
            running: "26.11.39",
            pinnedReleaseId: null,
            error: null,
            retrying: targetWaitsForAdmin ? "waits_for_admin" : null,
          },
        }
      );
      const words = page.main();
      const marked = [
        ...document.querySelectorAll("main [data-slot=badge]"),
      ].map((badge) => badge.textContent?.trim());
      return {
        times: words.split(sentence).length - 1,
        where: words.includes(`Rollout status${sentence}`),
        release: words.includes("Target release26.11.40Rollout status"),
        marked: marked.includes("26.11.40"),
      };
    };

    expect({
      waiting: await shown(true),
      notWaiting: await shown(false),
    }).toStrictEqual({
      waiting: { times: 1, where: true, release: true, marked: true },
      notWaiting: { times: 0, where: false, release: true, marked: false },
    });
  });

  it("says why its deploy was set aside, as needing a look, and adds nothing to a failure the last deploy already names", async () => {
    const page = await openReleases(
      {
        window: null,
        open: true,
        opensAt: null,
        closesAt: null,
        outsideWindowReleaseId: null,
        secretsBehind: false,
      },
      {
        target: "26.11.40",
        standing: {
          id: "acme",
          name: "Acme",
          state: "set_aside",
          windowOpensAt: null,
          place: null,
          late: null,
          held: false,
          step: null,
          since: null,
          reason: "Cloudflare refused too many requests.",
          running: "26.11.39",
          pinnedReleaseId: null,
          error: null,
          retrying: null,
        },
      }
    );

    const setAside = page.main();
    const failed = await openReleases(
      {
        window: null,
        open: true,
        opensAt: null,
        closesAt: null,
        outsideWindowReleaseId: null,
        secretsBehind: false,
      },
      {
        target: "26.11.40",
        deploy: {
          releaseId: "26.11.40",
          status: "failed",
          error: "probe_unanswered",
          startedAt: at,
        },
        standing: {
          id: "acme",
          name: "Acme",
          state: "failed",
          windowOpensAt: null,
          place: null,
          late: null,
          held: false,
          step: null,
          since: null,
          reason: "It didn't answer.",
          running: "26.11.39",
          pinnedReleaseId: null,
          error: "probe_unanswered",
          retrying: null,
        },
      }
    );

    expect({
      setAside: setAside.includes(
        "Rollout statusSet aside after platform faults: Cloudflare refused too many requests."
      ),
      failed: failed.main().includes("Rollout status"),
    }).toStrictEqual({ setAside: true, failed: false });
  });
});

/** Whether the Setup's part headed `first` comes before the one headed `then`. */
const before = (first: string, then: string): boolean => {
  const one = document.querySelector(`section[aria-labelledby="${first}"]`);
  const other = document.querySelector(`section[aria-labelledby="${then}"]`);
  return (
    one !== null &&
    other !== null &&
    [...document.querySelectorAll("section[aria-labelledby]")].indexOf(one) <
      [...document.querySelectorAll("section[aria-labelledby]")].indexOf(other)
  );
};

/** The part headed `id`'s button named `name`, by its words. */
const buttonOf = (id: string, name: string) => {
  const part = document.querySelector(`section[aria-labelledby="${id}"]`);
  return part === null ? undefined : buttonIn(part, name);
};

/** The button that unfolds how its people sign in, while none is given. */
const setUp = () => buttonOf("sign-in", "Set up");

/** The field of its Entra tenant, under how its people sign in. */
const tenantField = () =>
  document.querySelector<HTMLInputElement>('input[name="entraTenantId"]');

/** The time zone offered as `zone` in the list open now. */
const zoneOption = (zone: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((each) =>
    each.textContent?.includes(zone)
  );

describe("what an organization's Setup puts first", () => {
  it("opens on what needs a look, ahead of how it stands, each with the way to see to it", async () => {
    await openSetup(
      setupOf({
        configPending: true,
        account: {
          generation: 2,
          rotatedAt: at,
          rotationLiveAt: null,
          configChangedAt: at,
        },
      })
    );
    const needs =
      document.querySelector('section[aria-labelledby="needs"]') ?? document;

    expect({
      first: before("needs", "stands"),
      count: (partOf("needs") ?? "").includes("2 items need attention"),
      toSettings: [
        ...needs.querySelectorAll<HTMLAnchorElement>(
          'a[href="/organizations/acme/setup?tab=settings"]'
        ),
      ].length,
    }).toStrictEqual({ first: true, count: true, toSettings: 2 });
  });

  it("takes staff from Stephen's need down to his numbers, with the keyboard there", async () => {
    await openWithStephen({ ...quiet, failed: 10 });
    const scrolled = vi.fn<() => void>();
    const heading = document.querySelector<HTMLElement>("#stephen");
    if (heading !== null) {
      heading.scrollIntoView = () => {
        scrolled();
      };
    }
    await act(() => {
      buttonOf("needs", "View Stephen")?.click();
    });

    expect({
      scrolled: scrolled.mock.calls.length,
      focused: document.activeElement === heading,
    }).toStrictEqual({ scrolled: 1, focused: true });
  });

  it("puts applying its settings first on Settings while a change waits, its sign-in folded under Set up until staff open it", async () => {
    await openSetup(setupOf({ configPending: true }), "settings");
    const folded = tenantField()?.closest("[hidden]") !== null;
    const applyFirst = before("apply", "sign-in");
    const says = (partOf("sign-in") ?? "").includes("Not configured yet.");
    await act(() => {
      setUp()?.click();
    });
    await settle();
    const opened = setUp()?.getAttribute("aria-expanded");
    const shown = tenantField()?.closest("[hidden]") ?? null;
    await openSetup(setupOf(), "settings");

    expect({
      applyFirst,
      says,
      folded,
      opened,
      shown,
      // Nothing waiting: how its people sign in first, as ever.
      calm: before("sign-in", "apply"),
    }).toStrictEqual({
      applyFirst: true,
      says: true,
      folded: true,
      opened: "true",
      shown: null,
      calm: true,
    });
  });

  it("gives staff the Microsoft approval link for its tenant, and says what it lacks without one", async () => {
    const signIn = {
      domains: ["acme.example"],
      admins: ["ada@acme.example"],
      entraTenantId: "00000000-0000-4000-8000-000000000003",
    };
    const live = setupOf({ signIn });
    const staged = {
      ...live,
      provisioning: {
        ...live.provisioning,
        hostname: "acme.staging.joingrasp.app",
      },
    };
    await openSetup(live, "settings");
    const copies = buttonOf("microsoft-approval", "Copy link") !== undefined;
    const production = partOf("microsoft-approval");
    await openSetup(staged, "settings");
    const staging = partOf("microsoft-approval");
    await openSetup(
      setupOf({
        signIn: {
          domains: signIn.domains,
          admins: signIn.admins,
          googleHostedDomain: "acme.example",
        },
      }),
      "settings"
    );

    const query = `/microsoft/approve?tenant=${signIn.entraTenantId}`;
    expect({
      copies,
      production: production?.includes(`https://auth.joingrasp.app${query}`),
      staging: staging?.includes(`https://auth.staging.joingrasp.app${query}`),
      lacking: partOf("microsoft-approval")?.includes(
        "No Microsoft Entra tenant ID yet."
      ),
      copiesNothing: buttonOf("microsoft-approval", "Copy link"),
    }).toStrictEqual({
      copies: true,
      production: true,
      staging: true,
      lacking: true,
      copiesNothing: undefined,
    });
  });

  it("gives no Microsoft approval link to an on-prem install, while where it is hosted can't be read, or before it has a domain", async () => {
    const live = setupOf({
      signIn: {
        domains: ["acme.example"],
        admins: ["ada@acme.example"],
        entraTenantId: "00000000-0000-4000-8000-000000000003",
      },
    });
    const onPrem: ClientHostingView = {
      clientId: acme.id,
      hosting: { hosting: "on_prem", jurisdiction: "eu" },
      placement: null,
      destinationId: null,
      state: { live: false, setup: null, last: null },
      offboardedAt: null,
      operation: null,
      suggestedReleaseId: null,
      notStarted: "on_prem",
      run: null,
      going: false,
    };
    const shown = () => ({
      part: partOf("microsoft-approval") !== null,
      unread: partOf("microsoft-approval")?.includes("This didn’t load"),
      lacksDomain: partOf("microsoft-approval")?.includes(
        "Configure a domain for this organization first to get the link."
      ),
      copies: buttonOf("microsoft-approval", "Copy link") !== undefined,
    });

    await openSetup(live, "settings", { fetchClientHosting: onPrem });
    const installed = { ...shown(), signIn: partOf("sign-in") !== null };
    await openSetup(live, "settings", {
      fetchClientHosting: () => {
        throw new FailedError();
      },
    });
    const unread = shown();
    await openSetup(
      {
        ...live,
        provisioning: { ...live.provisioning, hostname: null },
      },
      "settings"
    );
    const addressless = shown();

    expect({ installed, unread, addressless }).toStrictEqual({
      installed: {
        part: false,
        unread: undefined,
        lacksDomain: undefined,
        copies: false,
        signIn: true,
      },
      unread: { part: true, unread: true, lacksDomain: false, copies: false },
      addressless: {
        part: true,
        unread: false,
        lacksDomain: true,
        copies: false,
      },
    });
  });

  it("removes its Teams bot only once staff confirm, saying Stephen stops answering there", async () => {
    const page = await openSetup(setupOf({ teamsBot: bot }), "settings", {
      setTeamsBotFn: { done: true },
    });
    const sent = () =>
      page.calls
        .filter(({ fn }) => fn === "setTeamsBotFn")
        .map(({ data }) => data);
    await press(
      () =>
        document.querySelector('section[aria-labelledby="teams"]') ?? document,
      "Change"
    );
    await press(
      () =>
        document.querySelector('section[aria-labelledby="teams"]') ?? document,
      "Remove bot"
    );
    const asked = askedNow()?.textContent ?? "";
    const beforeConfirming = sent().length;
    await press(() => askedNow() ?? document, "Remove bot");
    await until(() => sent().length > 0);

    expect({
      asked: asked.includes(
        "Stephen stops answering in Teams for this organization"
      ),
      beforeConfirming,
      sent: sent(),
    }).toStrictEqual({
      asked: true,
      beforeConfirming: 0,
      sent: [{ clientId: "acme", bot: null }],
    });
  });

  it("finds its time zone by a city typed, and sets the window in it", async () => {
    const page = await openReleases({
      window: null,
      open: true,
      opensAt: null,
      closesAt: null,
      outsideWindowReleaseId: null,
      secretsBehind: false,
    });
    await press(page.part, "Set a window");
    await act(() => {
      const [, weeknightsChoice] = page
        .part()
        .querySelectorAll<HTMLElement>('[role="radio"]');
      weeknightsChoice?.click();
    });
    await settle();
    const zone = () =>
      page.part().querySelector<HTMLInputElement>('input[role="combobox"]');
    await act(() => {
      const input = zone();
      if (input !== null) {
        input.focus();
        Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          "value"
        )?.set?.call(input, "lima");
        input.dispatchEvent(new window.Event("input", { bubbles: true }));
      }
    });
    await until(() => zoneOption("America/Lima") !== undefined);
    const offered = document.querySelectorAll('[role="option"]').length;
    await act(() => {
      zoneOption("America/Lima")?.click();
    });
    await settle();
    await press(page.part, "Save");
    await until(() => page.sent("setWindowFn").length > 0);

    expect({
      narrowed: offered < 5,
      sent: page.sent("setWindowFn"),
    }).toStrictEqual({
      narrowed: true,
      sent: [
        {
          clientId: "acme",
          window: { ...weeknights, timeZone: "America/Lima" },
        },
      ],
    });
  });
});
