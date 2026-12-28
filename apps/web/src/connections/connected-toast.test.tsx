// @vitest-environment happy-dom
import type { ListedConnection } from "@grasp-os/shared/connections";
import { toast, Toaster } from "@grasp-os/ui/components/toast";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { ConnectedToast, returnedOf } from "./connected-toast.tsx";

// What a flow ends on, once the provider sent the person back: a toast in
// the corner, never a dialog, saying what was connected, whether again,
// who may use it, and for a new one to a suite or an app, the reads that
// connecting allowed, or that an owner at the app still has to approve
// Grasp's app there, once.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// Someone who asked for less motion: the page stands still, and the test
// reads it without waiting on animations the test DOM can't run.
Reflect.set(window, "matchMedia", (query: string) => ({
  matches: query.includes("reduce"),
  media: query,
  onchange: null,
  addEventListener: () => {
    // Nothing changes during a test.
  },
  removeEventListener: () => {
    // Nothing to stop.
  },
  dispatchEvent: () => false,
}));

const connection = (
  change: Partial<ListedConnection> = {}
): ListedConnection => ({
  id: "c1",
  source: "native",
  provider: "microsoft",
  name: "Microsoft 365",
  scope: "personal",
  status: "active",
  ownerUserId: "u1",
  connectedBy: "u1",
  connectedByName: "Ada",
  accountName: "ada@example.com",
  createdAt: "2026-10-22T08:00:00.000Z",
  ...change,
});

let root: Root | undefined;

/** The page back from a flow for `shown`, counting how often it said so; `draw` draws it again. */
const returned = async (
  shown?: ListedConnection,
  {
    app = "Microsoft 365",
    again = false,
    pending = false,
    reads = 0,
  }: {
    app?: string;
    again?: boolean;
    pending?: boolean;
    /** What was read of the reads connecting allowed, or still `unread`. */
    reads?: number | null | "unread";
  } = {}
): Promise<{
  count: { said: number };
  draw: (read?: number | null) => Promise<void>;
}> => {
  const count = { said: 0 };
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const draw = async (
    read: number | null | undefined = reads === "unread" ? undefined : reads
  ): Promise<void> => {
    await act(async () => {
      root?.render(
        <I18nProvider i18n={i18n}>
          <ConnectedToast
            again={again}
            app={app}
            connection={shown}
            pending={pending}
            reads={read}
            onShown={() => {
              count.said += 1;
            }}
          />
          <Toaster />
        </I18nProvider>
      );
      await Promise.resolve();
    });
  };
  await draw();
  return { count, draw };
};

const toasts = (): string[] =>
  [...document.querySelectorAll('[data-slot="toast"]')].map(
    (each) => each.textContent
  );

describe("what a connection ends on", () => {
  afterEach(() => {
    act(() => {
      toast.dismiss();
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("says in a toast, not a dialog, that the app is connected and only they can use it", async () => {
    const { count } = await returned(connection());
    expect({
      said: count.said,
      dialog: document.querySelector('[role="dialog"]'),
      toasts: toasts(),
    }).toStrictEqual({
      said: 1,
      dialog: null,
      toasts: [
        expect.stringMatching(
          /Microsoft 365 is connected.*Only you can use it\./u
        ),
      ],
    });
  });

  it("says one for the company is theirs to open up", async () => {
    await returned(
      connection({
        source: "connector",
        provider: "hubspot",
        scope: "shared",
        ownerUserId: null,
      }),
      { app: "HubSpot" }
    );
    expect(toasts()).toStrictEqual([
      expect.stringMatching(
        /HubSpot is connected.*For the company\. You choose who may use it\./u
      ),
    ]);
  });

  it("waits for the reads a new connection started with, then says Grasp may read with it and changes stay off", async () => {
    const { count, draw } = await returned(connection(), { reads: "unread" });
    const waiting = count.said;
    await draw(11);
    expect({ waiting, said: count.said, toasts: toasts() }).toStrictEqual({
      waiting: 0,
      said: 1,
      toasts: [
        expect.stringMatching(
          /Microsoft 365 is connected.*Grasp may read with it in your chats; changes stay off until you allow them\./u
        ),
      ],
    });
  });

  it("says a new one for the company has its reads allowed, for the admin to choose who may use it", async () => {
    await returned(connection({ scope: "shared", ownerUserId: null }), {
      reads: 11,
    });
    expect(toasts()).toStrictEqual([
      expect.stringMatching(
        /Microsoft 365 is connected.*Its tools that only read are allowed; choose who may use it\./u
      ),
    ]);
  });

  it("says who may use one whose reads couldn't be read, as before", async () => {
    await returned(connection(), { reads: null });
    expect(toasts()).toStrictEqual([
      expect.stringMatching(
        /Microsoft 365 is connected.*Only you can use it\./u
      ),
    ]);
  });

  it("says an owner at the app still has to approve Grasp's app, when the vendor counts no installation yet", async () => {
    await returned(
      connection({ source: "connector", provider: "notes", name: "Notes" }),
      { app: "Notes", pending: true }
    );
    expect(toasts()).toStrictEqual([
      expect.stringMatching(
        /Notes is connected.*An owner of your organization at Notes still has to approve Grasp's app\./u
      ),
    ]);
  });

  it("says connected again after signing in again", async () => {
    await returned(connection(), { again: true });
    expect(toasts()).toStrictEqual([
      expect.stringContaining("Microsoft 365 is connected again"),
    ]);
  });

  it("says it once, however often the page draws", async () => {
    const { count, draw } = await returned(connection());
    await draw();
    await draw();
    expect({ said: count.said, toasts: toasts().length }).toStrictEqual({
      said: 1,
      toasts: 1,
    });
  });

  it("says nothing without a connection the page lists", async () => {
    const { count } = await returned();
    expect({ said: count.said, toasts: toasts() }).toStrictEqual({
      said: 0,
      toasts: [],
    });
  });
});

const shared = (
  id: string,
  status: ListedConnection["status"],
  accountName: string | null,
  change: Partial<ListedConnection> = {}
): ListedConnection =>
  connection({
    id,
    status,
    accountName,
    scope: "shared",
    ownerUserId: null,
    ...change,
  });

describe("whether a connection connected its app again", () => {
  it("is again only beside a stopped connection of the same account, or of a connector that names none", () => {
    const made = shared("new", "active", "ada@example.com");
    const unnamed = { source: "connector", provider: "hubspot" } as const;
    expect({
      sameAccount: returnedOf(
        [made, shared("old", "needs_reauth", "ada@example.com")],
        "new"
      ).again,
      anotherAccount: returnedOf(
        [made, shared("old", "needs_reauth", "bob@example.com")],
        "new"
      ).again,
      personalStopped: returnedOf(
        [
          made,
          connection({
            id: "old",
            status: "needs_reauth",
            accountName: "ada@example.com",
          }),
        ],
        "new"
      ).again,
      unnamed: returnedOf(
        [
          shared("new", "active", null, unnamed),
          shared("old", "needs_reauth", null, unnamed),
        ],
        "new"
      ).again,
    }).toStrictEqual({
      sameAccount: true,
      anotherAccount: false,
      personalStopped: false,
      unnamed: true,
    });
  });
});
