// @vitest-environment happy-dom
import type { ListedConnection } from "@grasp-os/shared/connections";
import type { OfferedCatalog } from "@grasp-os/shared/connector-catalog";
import type { OnboardingView } from "@grasp-os/shared/onboarding";
import { setupChoicesSchema } from "@grasp-os/shared/onboarding-choices";
import type {
  SetupChoices,
  SetupChoicesInput,
} from "@grasp-os/shared/onboarding-choices";
import { noContext } from "@grasp-os/shared/onboarding-context";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { TopErrorBar } from "../frame/top-error.tsx";
import { stopSpeaking } from "../voice/voice.ts";
import { SetupCard } from "./setup-card.tsx";
import { SetupStepBody } from "./setup-steps.tsx";
import type { SetupData } from "./setup-steps.tsx";
import { steps } from "./setup.ts";

// Where the documents live, a place pressed by mistake: pressed again, a
// place Grasp can't connect here is no longer noted, and a name asked for
// under "Search for something else" no longer asked for, as Dropbox and Box already
// were; what core is asked to keep says so. A place Grasp connects here
// glows only once connect lists it connected, not as it is pressed and its
// sign-in opens. Core's answers are faked, and Grasp connects to nothing
// here.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const view: OnboardingView = {
  roster: null,
  plan: null,
  progress: null,
  agreed: true,
  paused: false,
  kickoff: null,
  teamsInBrain: null,
  sponsor: null,
  context: noContext,
  waiting: 0,
  mailSends: true,
  mailDomain: "mail.example.test",
  mailHeld: null,
};

/** Confluence noted, and Basecamp asked for by name under "Search for something else". */
const choices: SetupChoices = {
  sources: ["confluence"],
  sourcesWanted: ["Basecamp"],
  hr: null,
};

const data: SetupData = {
  admin: "Ada",
  company: "Acme",
  view,
  links: [],
  documents: [],
  onGo: false,
  directory: null,
  suites: [],
  choices,
  signIn: ["microsoft"],
  ai: null,
  identity: {
    userId: "ada",
    email: "ada@acme.test",
    name: "Ada",
    role: "admin",
    teams: [],
    staff: false,
    expiresAt: "2026-11-24T00:00:00Z",
  },
};

let root: Root | undefined;

/** Lets every pending promise and render settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** What core holds of the admin's choices, as the step reads it again after each change. */
const held: { choices: SetupChoices; readers: Set<() => void> } = {
  choices,
  readers: new Set(),
};

const readHeld = (reader: () => void) => {
  held.readers.add(reader);
  return () => {
    held.readers.delete(reader);
  };
};

/** The sources step, showing `given` with the choices core holds. */
const Step = ({ given }: { given: SetupData }) => {
  const shownChoices = useSyncExternalStore(readHeld, () => held.choices);
  return (
    <SetupCard back={false} place="beside">
      <SetupStepBody
        data={{ ...given, choices: shownChoices }}
        askedFor={0}
        go={() => {}}
        message={null}
        onMessage={() => {}}
        onward={async () => {}}
        path={steps}
        step="sources"
        today="2026-11-23"
      />
    </SetupCard>
  );
};

/** The sign-ins the step started, by the app each is for. */
const started: string[] = [];

/**
 * The sources step, showing `given`, with `connected` the connections core
 * lists and `offered` the catalog, which connect answers once `answered`
 * settles, its first `failing` reads refused; at `at`; what core is asked to
 * keep. `live`, the step shows what core kept once it is read again; else it
 * keeps showing `given`'s choices.
 */
const shown = async (
  given: SetupData = data,
  {
    connected = [],
    live = false,
    offered = [],
    answered = Promise.resolve(),
    failing = 0,
    at = "/",
  }: {
    connected?: ListedConnection[];
    live?: boolean;
    offered?: OfferedCatalog["entries"];
    answered?: Promise<unknown>;
    failing?: number;
    at?: string;
  } = {}
): Promise<SetupChoicesInput[]> => {
  started.length = 0;
  // The voice refused, as when it can't be reached: no line goes out to be spoken.
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        await Promise.resolve(
          Response.json(
            { code: "speech.failed", message: "Not here" },
            { status: 503 }
          )
        )
    )
  );
  i18n.loadAndActivate({ locale: "en", messages: {} });
  const kept: SetupChoicesInput[] = [];
  held.choices = given.choices;
  let refusing = failing;
  const core = {
    withSession: async <T,>(
      action: (session: {
        onboarding: {
          saveChoices: (next: SetupChoicesInput) => Promise<SetupChoices>;
        };
        connections: {
          catalog: () => Promise<{ entries: OfferedCatalog["entries"] }>;
          list: () => Promise<ListedConnection[]>;
          catalogTools: () => Promise<never[]>;
          start: (input: { provider: string }) => Promise<{ url: string }>;
        };
      }) => Promise<T>
    ): Promise<T> =>
      await action({
        onboarding: {
          saveChoices: async (next) => {
            kept.push(next);
            if (live) {
              held.choices = setupChoicesSchema.parse(next);
              for (const reader of held.readers) {
                reader();
              }
            }
            return await Promise.resolve(live ? held.choices : choices);
          },
        },
        // Grasp offers only what `offered` holds to sign in to here: every other place is one to
        // note, unless already connected.
        connections: {
          catalog: async () => {
            await answered;
            if (refusing > 0) {
              refusing -= 1;
              throw new Error("Connect can't list its catalog");
            }
            return { entries: offered };
          },
          list: async () => {
            await answered;
            return connected;
          },
          catalogTools: async () => await Promise.resolve([]),
          start: async ({ provider }) => {
            started.push(provider);
            return await Promise.resolve({
              url: "https://sign-in.example.test/",
            });
          },
        },
      }),
  };
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <Step given={given} /> }),
    history: createMemoryHistory({ initialEntries: [at] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <TopErrorBar />
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  await settled();
  return kept;
};

/** The press on the place named `name`, if it has one: its title's words, stretched over the whole tile; or the search under them all. */
const placePress = (name: string): HTMLElement | undefined =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[aria-label="Where your documents live"] button, ul + button'
    ),
  ].find((each) => each.textContent?.trim().startsWith(name));

/** Presses the place named `name`, as a person does. */
const pressPlace = async (name: string): Promise<void> => {
  const tile = placePress(name);
  if (tile === undefined) {
    throw new TypeError(`No place ${name}`);
  }
  await act(async () => {
    tile.click();
    await Promise.resolve();
  });
  await settled();
};

describe("a place pressed again on the sources step", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
      stopSpeaking();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it("is no longer noted when it can't be connected here, and a name asked for is no longer asked for", async () => {
    const kept = await shown();
    await pressPlace("Confluence");
    await pressPlace("Basecamp");
    expect(kept).toStrictEqual([
      { sources: [], sourcesWanted: ["Basecamp"], hr: null },
      { sources: ["confluence"], sourcesWanted: [], hr: null },
    ]);
  });

  it("leaves an app asked for by name that is connected already, while one that isn't still goes", async () => {
    // Acme Wiki, asked for under "Search for something else" and connected for everyone since.
    const wiki: ListedConnection = {
      id: "wiki",
      source: "connector",
      provider: "acme-wiki",
      name: "Acme Wiki",
      scope: "shared",
      status: "active",
      ownerUserId: null,
      connectedBy: "ada",
      connectedByName: "Ada",
      accountName: null,
      createdAt: "2026-11-20T09:00:00Z",
    };
    const kept = await shown(
      {
        ...data,
        choices: {
          sources: [],
          sourcesWanted: ["Basecamp", "Acme Wiki"],
          hr: null,
        },
      },
      { connected: [wiki] }
    );
    const connected = placePress("Acme Wiki");
    // Pressed where a person would, if it can be.
    if (connected !== undefined) {
      await act(async () => {
        connected.click();
        await Promise.resolve();
      });
      await settled();
    }
    await pressPlace("Basecamp");
    expect({
      shown: document.body.textContent?.includes("Acme Wiki"),
      pressable: connected !== undefined,
      kept,
    }).toStrictEqual({
      shown: true,
      pressable: false,
      kept: [{ sources: [], sourcesWanted: ["Acme Wiki"], hr: null }],
    });
  });
});

/** What a screen reader hears of each place's press: its name, and whether it is pressed. */
const placesHeard = (): { name: string; pressed: string | null }[] =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[aria-label="Where your documents live"] button'
    ),
  ].map((each) => {
    const copy = each.cloneNode(true);
    if (copy instanceof Element) {
      for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
        hidden.remove();
      }
    }
    return {
      name: (copy.textContent ?? "").replaceAll(/\s+/gu, " ").trim(),
      pressed: each.getAttribute("aria-pressed"),
    };
  });

/** Every place as heard, with Box `box`. */
const heard = (box: { name: string; pressed: string }) => [
  { name: "SharePoint", pressed: null },
  { name: "OneDrive", pressed: null },
  { name: "Microsoft Teams", pressed: null },
  { name: "Google Drive", pressed: null },
  { name: "Confluence, noted", pressed: null },
  { name: "Notion", pressed: null },
  { name: "Dropbox", pressed: "false" },
  box,
  { name: "Basecamp, requested", pressed: null },
];

describe("what each place on the sources step says", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
      stopSpeaking();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it("names its state once, and Box and Dropbox say whether they are asked for as they are pressed", async () => {
    await shown(data, { live: true });
    const before = placesHeard();
    await pressPlace("Box");
    const asked = placesHeard();
    await pressPlace("Box");
    const again = placesHeard();
    expect({ before, asked, again }).toStrictEqual({
      before: heard({ name: "Box", pressed: "false" }),
      asked: heard({ name: "Box, requested", pressed: "true" }),
      again: heard({ name: "Box", pressed: "false" }),
    });
  });
});

/** An app as the catalog offers it: a connector anyone signs in to. */
const offeredConnector = (
  id: string,
  name: string
): OfferedCatalog["entries"][number] => ({
  source: "connector",
  id,
  name,
  categories: [],
  toolCount: null,
  logo: null,
  group: "Other",
  auth: "managed",
  offered: true,
});

const catalog = [
  offeredConnector("notion", "Notion"),
  offeredConnector("linear", "Linear"),
];

/** The app `id`, connected for everyone. */
const connectedFor = (id: string, name: string): ListedConnection => ({
  id: `${id}-1`,
  source: "connector",
  provider: id,
  name,
  scope: "shared",
  status: "active",
  ownerUserId: null,
  connectedBy: "ada",
  connectedByName: "Ada",
  accountName: null,
  createdAt: "2026-11-20T09:00:00Z",
});

/** What a screen reader hears of each place named `name`, pressable or not. */
const heardOf = (name: string): string[] =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[aria-label="Where your documents live"] > li'
    ),
  ]
    .map((each) => {
      const copy = each.cloneNode(true);
      if (copy instanceof Element) {
        for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
          hidden.remove();
        }
      }
      return (copy.textContent ?? "").replaceAll(/\s+/gu, " ").trim();
    })
    .filter((said) => said === name || said.startsWith(`${name},`));

/** Presses Escape, as a person closes a dialog. */
const pressEscape = async (): Promise<void> => {
  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
    await Promise.resolve();
  });
  await settled();
};

/** Presses the button named `name`. */
const pressButton = async (name: string): Promise<void> => {
  const button = [...document.querySelectorAll<HTMLElement>("button")].find(
    (each) => each.textContent?.trim() === name
  );
  if (button === undefined) {
    throw new TypeError(`No button ${name}`);
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
  await settled();
};

/** Whether a dialog is open over the step. */
const dialogOpen = (): boolean =>
  document.querySelector('[role="dialog"]') !== null;

describe("a place Grasp connects here, on the sources step", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
      stopSpeaking();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps nothing when its sign-in is closed unfinished, and is noted once a sign-in starts", async () => {
    const sentTo = vi
      .spyOn(window.location, "assign")
      .mockImplementation(() => {});
    const kept = await shown(
      { ...data, choices: { sources: [], sourcesWanted: [], hr: null } },
      { live: true, offered: catalog }
    );
    await pressPlace("Notion");
    const opened = dialogOpen();
    await pressEscape();
    const closed = {
      dialog: dialogOpen(),
      heard: heardOf("Notion"),
      kept: [...kept],
    };
    await pressPlace("Notion");
    await pressButton("Sign in to Notion");
    expect({
      opened,
      closed,
      kept,
      started,
      sentTo: sentTo.mock.calls,
    }).toStrictEqual({
      opened: true,
      closed: { dialog: false, heard: ["Notion"], kept: [] },
      kept: [{ sources: ["notion"], sourcesWanted: [], hr: null }],
      started: ["notion"],
      sentTo: [["https://sign-in.example.test/"]],
    });
  });

  it("leaves nothing behind when an app picked under Search for something else isn't signed in to", async () => {
    const kept = await shown(
      { ...data, choices: { sources: [], sourcesWanted: [], hr: null } },
      { live: true, offered: catalog }
    );
    await pressPlace("Search for something else");
    const linear = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((each) => each.textContent?.includes("Linear"));
    await act(async () => {
      linear?.click();
      await Promise.resolve();
    });
    await settled();
    const opened = dialogOpen();
    await pressEscape();
    expect({
      found: linear !== undefined,
      opened,
      closed: dialogOpen(),
      heard: heardOf("Linear"),
      kept,
    }).toStrictEqual({
      found: true,
      opened: true,
      closed: false,
      heard: [],
      kept: [],
    });
  });

  it("finds an app under Search for something else by a product it reaches, and asks for none it holds", async () => {
    await shown(
      { ...data, choices: { sources: [], sourcesWanted: [], hr: null } },
      {
        live: true,
        offered: [
          ...catalog,
          {
            ...offeredConnector("acme-suite", "Acme Suite"),
            products: ["Inkwell", "Ledgerly"],
          },
        ],
      }
    );
    await pressPlace("Search for something else");
    const search = document.querySelector<HTMLInputElement>(
      'input[aria-label="Search apps"]'
    );
    const typed = async (value: string): Promise<string[]> => {
      await act(async () => {
        if (search !== null) {
          const prototype = Reflect.getPrototypeOf(search) ?? {};
          Reflect.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
            search,
            value
          );
          search.dispatchEvent(new Event("input", { bubbles: true }));
        }
        await Promise.resolve();
      });
      await settled();
      return [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(
        (each) => (each.textContent ?? "").trim()
      );
    };
    expect({
      product: await typed("Inkwell"),
      unknown: await typed("Basecamp"),
    }).toStrictEqual({
      // Its logo's letter, then its name; and nothing to ask for.
      product: ["AAcme Suite"],
      unknown: ["Ask for “Basecamp”"],
    });
  });

  it("is neither pressed nor drawn chosen before connect answers", async () => {
    const answer = Promise.withResolvers<boolean>();
    const kept = await shown(
      {
        ...data,
        choices: {
          sources: ["confluence"],
          sourcesWanted: ["Basecamp"],
          hr: null,
        },
      },
      { offered: catalog, answered: answer.promise }
    );
    const waiting = {
      confluence: heardOf("Confluence"),
      basecamp: heardOf("Basecamp"),
    };
    await pressPlace("Notion");
    const pressedEarly = { dialog: dialogOpen(), kept: [...kept] };
    await act(async () => {
      answer.resolve(true);
      await answer.promise;
    });
    await settled();
    expect({
      waiting,
      pressedEarly,
      answered: {
        confluence: heardOf("Confluence"),
        basecamp: heardOf("Basecamp"),
      },
    }).toStrictEqual({
      waiting: { confluence: ["Confluence"], basecamp: ["Basecamp"] },
      pressedEarly: { dialog: false, kept: [] },
      answered: {
        confluence: ["Confluence, noted"],
        basecamp: ["Basecamp, requested"],
      },
    });
  });

  it("says a sign-in that came back unfinished didn't connect, draws nothing connected, and lets an app picked under Search for something else go", async () => {
    // As the sign-ins left them: Notion noted, Linear asked for, each as its sign-in started.
    const kept = await shown(
      {
        ...data,
        choices: { sources: ["notion"], sourcesWanted: ["Linear"], hr: null },
      },
      {
        live: true,
        offered: catalog,
        at: "/?connectionError=connection.provider_refused",
      }
    );
    const before = { notion: heardOf("Notion"), linear: heardOf("Linear") };
    await pressPlace("Linear");
    expect({
      said: document.body.textContent?.includes("The app didn't connect"),
      before,
      linear: heardOf("Linear"),
      kept,
    }).toStrictEqual({
      said: true,
      before: { notion: ["Notion"], linear: ["Linear"] },
      linear: [],
      kept: [{ sources: ["notion"], sourcesWanted: [], hr: null }],
    });
  });

  it("is read again each time the person tries again after connect couldn't answer, and only then answers a press", async () => {
    const kept = await shown(
      { ...data, choices: { sources: [], sourcesWanted: [], hr: null } },
      { live: true, offered: catalog, failing: 2 }
    );
    await pressPlace("Notion");
    await pressPlace("Search for something else");
    const failed = {
      dialog: dialogOpen(),
      search: document.querySelector('[role="option"]') !== null,
      kept: [...kept],
    };
    await pressButton("Try again");
    // Failed again: said again, with its button.
    const failedAgain = {
      said: !(
        document
          .querySelector('[data-slot="top-error"]')
          ?.hasAttribute("inert") ?? true
      ),
      dialog: dialogOpen(),
    };
    await pressButton("Try again");
    await pressPlace("Notion");
    expect({
      failed,
      failedAgain,
      opened: dialogOpen(),
      title: document
        .querySelector('[role="dialog"]')
        ?.textContent?.includes("Notion"),
    }).toStrictEqual({
      failed: { dialog: false, search: false, kept: [] },
      failedAgain: { said: true, dialog: false },
      opened: true,
      title: true,
    });
  });

  it("says it is connected once connect lists it, as an app asked for by name", async () => {
    await shown(
      {
        ...data,
        choices: { sources: ["notion"], sourcesWanted: ["Linear"], hr: null },
      },
      {
        connected: [
          connectedFor("notion", "Notion"),
          connectedFor("linear", "Linear"),
        ],
        offered: catalog,
      }
    );
    expect({
      notion: heardOf("Notion"),
      linear: heardOf("Linear"),
    }).toStrictEqual({
      notion: ["Notion, connected"],
      linear: ["Linear, connected"],
    });
  });

  it("is neither noted nor asked for while it isn't connected, as a place Grasp doesn't connect is", async () => {
    await shown(
      {
        ...data,
        choices: {
          sources: ["notion", "confluence"],
          sourcesWanted: ["Linear", "Basecamp"],
          hr: null,
        },
      },
      { offered: catalog }
    );
    expect({
      notion: heardOf("Notion"),
      linear: heardOf("Linear"),
      confluence: heardOf("Confluence"),
      basecamp: heardOf("Basecamp"),
    }).toStrictEqual({
      notion: ["Notion"],
      linear: ["Linear"],
      confluence: ["Confluence, noted"],
      basecamp: ["Basecamp, requested"],
    });
  });
});
