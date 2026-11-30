// @vitest-environment happy-dom
import { describe, expect, it } from "vite-plus/test";

import {
  act,
  answeredAdmin,
  gridRow,
  openAdmin,
  settle,
  until,
} from "../../test/app.tsx";
import type { ClientSetup } from "../clients/setup.ts";
import type { WatchedSignals } from "../clients/watch-signals.ts";
import type { ChangePreview } from "../rollout/change-preview.ts";

// What an organization's Setup says of its own staff's secrets, its Teams
// bot and how Stephen fares there, and which tab it opens on, as the
// browser shows them from the Setup the Worker answers. What the Worker
// answers is in workerd (test/client-sealed-secrets.test.ts,
// test/client-teams-bot.test.ts, test/stephen-watch.test.ts); the rest of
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
  staffWindow: {
    window: null,
    open: false,
    live: false,
    staffSignIn: false,
  },
  sealedSecrets: [],
  watched: null,
  workers: [],
  resources: null,
  releases: [],
  newestReleaseId: null,
  moreReleases: false,
  target: null,
  deploy: null,
  history: [],
  ...overrides,
});

/** Acme's Setup on `tab` (how it stands when none), the Worker answering `setup`. */
const openSetup = async (setup: ClientSetup, tab?: string) =>
  await openAdmin(
    `/organizations/acme/setup${tab === undefined ? "" : `?tab=${tab}`}`,
    {
      fetchClientGrid: [acme],
      fetchClientAdmin: answeredAdmin({ client: acme }),
      fetchClientSetup: setup,
      fetchPinChoices: { releases: [] },
      fetchClientHosting: null,
      fetchProvisioningProgress: null,
      fetchClientAiStatus: null,
    }
  );

/** A quiet day for Stephen: no signal over its bar. */
const quiet: WatchedSignals = {
  hours: 24,
  refused: 2,
  answered: 40,
  failed: 1,
  busy: 0,
  sendFailed: 0,
  uninstalled: 0,
  p50Ms: 4000,
  p90Ms: 8000,
  companyAgain: 0,
  personalAgain: 0,
};

const bot = {
  appId: "00000000-0000-4000-8000-000000000001",
  tenantId: "00000000-0000-4000-8000-000000000002",
  secretExpiresOn: "2027-01-01",
};

describe("an organization's Setup", () => {
  it("opens on how it stands for a tab it doesn't have", async () => {
    const { container } = await openSetup(setupOf(), "nothing");

    expect(
      container.querySelector('section[aria-labelledby="stands"]')
    ).not.toBeNull();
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
    const withDays = async (days: number) => {
      const { main } = await openSetup(
        setupOf({ teamsBot: bot, teamsBotSecretDays: days })
      );
      return main();
    };
    const far = await withDays(90);
    const soon = await withDays(20);
    const expired = await withDays(-1);

    expect({
      far: far.includes("Its Teams bot's secret"),
      soon: soon.includes("Its Teams bot's secret expires in 20 days."),
      expired: expired.includes(
        "Its Teams bot's secret has expired: Stephen can't answer in Teams."
      ),
    }).toStrictEqual({ far: false, soon: true, expired: true });
  });

  it("says a signal of Stephen's is over its bar while it is, and nothing on a quiet day", async () => {
    const over = await openSetup(
      setupOf({ watched: { readAt: at, signals: { ...quiet, failed: 10 } } })
    );
    const whileOver = over.main();
    const calm = await openSetup(
      setupOf({ watched: { readAt: at, signals: quiet } })
    );

    expect({
      whileOver: whileOver.includes("One of Stephen's signals is over its bar"),
      calm: calm.main().includes("over its bar:"),
    }).toStrictEqual({ whileOver: true, calm: false });
  });
});

/** Acme's Releases tab on Stable, the Worker answering each change; what it sent, by function. */
const openReleasesOnStable = async (preview: ChangePreview) => {
  const page = await openAdmin("/organizations/acme/setup?tab=releases", {
    fetchClientGrid: [acme],
    fetchClientAdmin: answeredAdmin({ client: acme }),
    fetchClientSetup: setupOf(),
    fetchPinChoices: {
      releases: [
        { id: "26.11.38", notes: "fix(web): the sidebar keeps its width" },
      ],
    },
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
    });
    const select = page.container.querySelector('select[name="channel"]');
    await act(() => {
      if (select instanceof window.HTMLSelectElement) {
        select.value = "beta";
      }
    });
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
