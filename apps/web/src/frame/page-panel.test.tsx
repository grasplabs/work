// @vitest-environment happy-dom

import { SidePanel } from "@grasp-os/ui/components/side-panel";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { durations } from "@grasp-os/ui/lib/tokens.values";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import {
  PagePanel,
  PagePanelHeader,
  PageWithPanel,
  usePagePanelShown,
} from "./page-panel.tsx";

// A page's side panel, as the frame seats it: beside the page where the
// page keeps its least beside it; where it would not, in the card in the
// page's place, or in a sheet where the window too is narrow; and gone
// with the page.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** What the page under test asks of its panel. */
interface Asked {
  shown?: boolean;
  open?: boolean;
  byRequest?: boolean;
  onOpenChange?: (open: boolean) => void;
  pageMinWidth?: number;
  /** Whether the panel has nothing a keyboard reaches, as while it loads. */
  bare?: boolean;
  /** Whether the panel has a dialog open, drawn elsewhere, as a delete's. */
  dialog?: boolean;
  /** Which page it is: another one claims the panel afresh. */
  which?: string;
}

/** An Escape the field answers itself, as a list's search clears. */
const answered = (event: { key: string; preventDefault: () => void }) => {
  if (event.key === "Escape") {
    event.preventDefault();
  }
};

/** The page's own button that shows and hides a panel it leaves to the frame. */
const Toggle = () => {
  const { shown, show } = usePagePanelShown();
  return (
    <button
      onClick={() => {
        show(!shown);
      }}
      type="button"
    >
      Details
    </button>
  );
};

/** The page under test: its column, and its panel while `shown`. */
const Page = ({
  shown = true,
  open,
  byRequest,
  onOpenChange,
  pageMinWidth,
  bare = false,
  dialog = false,
}: Asked) => (
  <p data-page="">
    The page
    <Toggle />
    {shown ? (
      <PagePanel
        byRequest={byRequest}
        label="Details"
        onOpenChange={onOpenChange}
        open={open}
        pageMinWidth={pageMinWidth}
      >
        <div data-scroller="">
          <span>The facts</span>
          {bare ? null : (
            <>
              <input aria-label="Note" />
              <input aria-label="Search" onKeyDown={answered} />
            </>
          )}
        </div>
        {dialog
          ? createPortal(<input aria-label="In a dialog" />, document.body)
          : null}
      </PagePanel>
    ) : null}
  </p>
);

/** The frame's page and panel, and beside them a chat's box, as a docked chat's. */
const Harness = (asked: Asked) => (
  <I18nProvider i18n={i18n}>
    <SidebarProvider>
      <PageWithPanel>
        <Page key={asked.which} {...asked} />
      </PageWithPanel>
      <textarea aria-label="Chat box" />
    </SidebarProvider>
  </I18nProvider>
);

const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await Promise.resolve();
  }
};

/** The card as wide as `width`: what the frame reads to seat the panel. */
const cardOf = (width: number) => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ width, height: 800 })
  );
};

/**
 * The card on a window `width` across, as the frame lays it: the whole
 * window under 1024px, where the sidebar is a sheet; from there, beside the
 * sidebar's 240px and two 6px gutters.
 */
const windowOf = (width: number, card = width < 1024 ? width : width - 252) => {
  vi.stubGlobal("innerWidth", width);
  cardOf(card);
};

/** What watches the card's size: told when the window changes under a drawn frame. */
const watchers = new Set<() => void>();

/** A ResizeObserver this test tells, as the browser's would be told. */
class Watching {
  readonly #told: () => void;
  constructor(told: () => void) {
    this.#told = told;
  }
  observe() {
    watchers.add(this.#told);
  }
  disconnect() {
    watchers.delete(this.#told);
  }
}

/** The window made `width` across under the drawn frame, its card `card` (narrower with a chat docked beside it). */
const resizedTo = async (width: number, card?: number): Promise<void> => {
  windowOf(width, card);
  await act(async () => {
    for (const told of watchers) {
      told();
    }
    await settled();
  });
};

/** Draws the harness as `asked`, again on the same root once made. */
const drawn = async (root: Root, asked: Asked): Promise<void> => {
  await act(async () => {
    root.render(<Harness {...asked} />);
    await settled();
  });
};

/** The element labelled `label`. */
const labelled = (label: string) =>
  document.querySelector<HTMLElement>(`[aria-label="${label}"]`);

/** What was typed in the panel. */
const note = () =>
  document.querySelector<HTMLInputElement>('input[aria-label="Note"]');

/** The panel's own scrolled part. */
const scroller = () => document.querySelector<HTMLElement>("[data-scroller]");

/** The close of the panel in the card. */
const cardClose = () =>
  document.querySelector<HTMLButtonElement>(
    '[data-slot="app-shell-page-in-card"] button[aria-label="Close"]'
  );

/** Escape pressed on `target`, as a keyboard sends it. */
const escapeOn = async (target: Element | null): Promise<void> => {
  await act(async () => {
    target?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      })
    );
    await settled();
  });
};

/** A chat docked beside the page on a laptop's window: the card 766px across. */
const DOCKED = [1440, 766] as const;

/** Where the panel stands: beside the page, in the card in its place, in a sheet, or nowhere in sight. */
const placed = () => {
  if (document.querySelector('[data-slot="app-shell-page-panel"]') !== null) {
    return "beside";
  }
  if (document.querySelector('[data-slot="app-shell-page-in-card"]') !== null) {
    return "card";
  }
  const sheet = document.querySelector('[role="dialog"]');
  return sheet?.textContent?.includes("The facts") === true ? "sheet" : "none";
};

/** The Close buttons in the panel's head. */
const closes = () =>
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[data-slot="side-panel"] button'
    ),
  ].filter((each) => each.getAttribute("aria-label") === "Close");

describe("a page's side panel", () => {
  const roots: Root[] = [];
  const mounted = () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    return { host, root };
  };

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", Watching);
  });

  afterEach(() => {
    act(() => {
      for (const root of roots.splice(0)) {
        root.unmount();
      }
    });
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    watchers.clear();
    document.body.replaceChildren();
  });

  it("keeps one Close in the head beside the page, whether or not the chat's button lies over its corner, and it closes", async () => {
    const closed = vi.fn<() => void>();
    const headed = (chatToggle: boolean) => (
      <I18nProvider i18n={i18n}>
        <SidebarProvider>
          <PageWithPanel chatToggle={chatToggle}>
            <PagePanel label="Details" open>
              <SidePanel aria-label="Details">
                <PagePanelHeader onClose={closed} title="Board minutes" />
              </SidePanel>
            </PagePanel>
          </PageWithPanel>
        </SidebarProvider>
      </I18nProvider>
    );
    cardOf(1200);
    const { root } = mounted();
    const counted: number[] = [];
    for (const chatToggle of [false, true]) {
      // oxlint-disable-next-line no-await-in-loop -- one drawing after another
      await act(async () => {
        root.render(headed(chatToggle));
        await settled();
      });
      counted.push(closes().length);
    }
    act(() => {
      closes()[0]?.click();
    });

    expect({ counted, closed: closed.mock.calls.length }).toStrictEqual({
      counted: [1, 1],
      closed: 1,
    });
  });

  it("stands beside the page while the page has one, and goes with it", async () => {
    cardOf(1200);
    const { host, root } = mounted();
    await drawn(root, {});
    const panel = () =>
      host.querySelector('[data-slot="app-shell-page-panel"]');
    const besideBefore = panel()?.textContent;
    await drawn(root, { shown: false });
    expect({ besideBefore, after: panel() }).toStrictEqual({
      besideBefore: "The facts",
      after: null,
    });
    // The page itself never moved into the panel.
    expect(host.querySelector("p")?.textContent).toBe("The pageDetails");
  });

  it("slides out with what it last showed, out of reach and without focus, and then is gone", async () => {
    vi.useFakeTimers();
    cardOf(1200);
    const { host, root } = mounted();
    const panel = () =>
      host.querySelector('[data-slot="app-shell-page-panel"]');
    // A page with nothing to put in it once what was open in it isn't.
    for (const open of [true, false]) {
      // oxlint-disable-next-line no-await-in-loop -- one drawing after another
      await act(async () => {
        root.render(
          <I18nProvider i18n={i18n}>
            <SidebarProvider>
              <PageWithPanel>
                <PagePanel label="Memory" open={open}>
                  {open ? <button type="button">Forget this</button> : null}
                </PagePanel>
              </PageWithPanel>
            </SidebarProvider>
          </I18nProvider>
        );
        await settled();
      });
      if (open) {
        panel()?.querySelector("button")?.focus();
      }
    }
    const leaving = {
      shows: panel()?.textContent,
      inReach: panel()?.closest("[inert]") === null,
      focused: panel()?.contains(document.activeElement),
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(durations.open);
    });
    expect({ leaving, after: panel() }).toStrictEqual({
      leaving: { shows: "Forget this", inReach: false, focused: false },
      after: null,
    });
  });

  // Where the page asks it open (its button), at windows either side of
  // the reference's switch (892px) and of the sidebar's (1024px).
  it.each([
    [640, "sheet"],
    [891, "sheet"],
    [892, "beside"],
    // The card narrow beside the sidebar, the window not: in the card.
    [1024, "card"],
    [1280, "beside"],
  ])("on a window %ipx across, stands %s", async (width, where) => {
    windowOf(width);
    const { root } = mounted();
    await drawn(root, { open: false });
    await drawn(root, { open: true });
    expect(placed()).toBe(where);
  });

  it("leaves beside the page sooner for a page that needs more beside it", async () => {
    // The audit trail's table, 952px whole: at 1440 the card leaves it 768.
    windowOf(1440);
    const { root } = mounted();
    await drawn(root, { open: false, pageMinWidth: 952 });
    await drawn(root, { open: true, pageMinWidth: 952 });
    const at1440 = placed();
    await resizedTo(1920);
    await drawn(root, { open: false, pageMinWidth: 952 });
    await drawn(root, { open: true, pageMinWidth: 952 });
    expect({ at1440, at1920: placed() }).toStrictEqual({
      at1440: "card",
      at1920: "beside",
    });
  });

  it("takes the card in the page's place, over nothing else, where only the card is too narrow, its close first, and closes by it", async () => {
    windowOf(...DOCKED);
    const heard: boolean[] = [];
    const asked: Asked = {
      open: true,
      byRequest: true,
      onOpenChange: (open) => {
        heard.push(open);
      },
    };
    const { root } = mounted();
    await drawn(root, asked);
    const page = document.querySelector("[data-page]");
    const docked = {
      placed: placed(),
      sheet: document.querySelector('[role="dialog"]') !== null,
      // The page out of reach and of sight, the chat beside it not.
      page: page?.closest("[inert]") !== null,
      chat: labelled("Chat box")?.closest("[inert]") !== null,
      // Its close first, as beside the page, and given focus as it opens.
      first:
        document.querySelector(
          '[data-slot="app-shell-page-in-card"] :is(button, input)'
        ) === cardClose(),
      focus: document.activeElement === cardClose(),
    };
    await act(async () => {
      cardClose()?.click();
      await settled();
    });
    expect({ docked, heard }).toStrictEqual({
      docked: {
        placed: "card",
        sheet: false,
        page: true,
        chat: false,
        first: true,
        focus: true,
      },
      heard: [false],
    });
  });

  it("gives the page back as it was as the panel leaves the card, scrolled where it was, and keeps the panel's own scroll as it moves", async () => {
    windowOf(1440);
    const { root } = mounted();
    await drawn(root, { open: false, byRequest: true });
    const page = document.querySelector<HTMLElement>("[data-page]");
    if (page !== null) {
      page.scrollTop = 240;
    }
    await resizedTo(...DOCKED);
    await drawn(root, { open: true, byRequest: true });
    const inCard = scroller();
    if (inCard !== null) {
      inCard.scrollTop = 120;
    }
    await resizedTo(1440);
    const beside = scroller()?.scrollTop;
    await resizedTo(390);
    const sheet = scroller()?.scrollTop;
    await resizedTo(...DOCKED);
    const back = scroller()?.scrollTop;
    await drawn(root, { open: false, byRequest: true });
    expect({
      beside,
      sheet,
      back,
      page: {
        inert: page?.closest("[inert]") !== null,
        scrolled: page?.scrollTop,
      },
    }).toStrictEqual({
      beside: 120,
      sheet: 120,
      back: 120,
      page: { inert: false, scrolled: 240 },
    });
  });

  it("gives its close focus as it opens in the card with nothing else a keyboard reaches, as while it loads", async () => {
    windowOf(...DOCKED);
    const { root } = mounted();
    await drawn(root, { open: false, byRequest: true, bare: true });
    await drawn(root, { open: true, byRequest: true, bare: true });
    expect({
      placed: placed(),
      focus: document.activeElement === cardClose(),
    }).toStrictEqual({ placed: "card", focus: true });
  });

  it("leaves focus in the chat's box as the chat docks beside an open panel, and takes it off the page it hides", async () => {
    windowOf(1440);
    const { root } = mounted();
    await drawn(root, { open: true, byRequest: true });
    const chat = labelled("Chat box");
    await act(async () => {
      chat?.focus();
      await settled();
    });
    await resizedTo(...DOCKED);
    const fromChat = {
      placed: placed(),
      chat: document.activeElement === chat,
    };
    await resizedTo(1440);
    const toggle = document.querySelector<HTMLElement>("[data-page] button");
    await act(async () => {
      toggle?.focus();
      await settled();
    });
    await resizedTo(...DOCKED);
    expect({
      fromChat,
      fromPage: {
        placed: placed(),
        inCard:
          document.activeElement?.closest(
            '[data-slot="app-shell-page-in-card"]'
          ) !== null,
      },
    }).toStrictEqual({
      fromChat: { placed: "card", chat: true },
      fromPage: { placed: "card", inCard: true },
    });
  });

  it("closes in the card on Escape from inside it, unless what had it answered it, and never on one from a dialog of its own or from the chat", async () => {
    windowOf(...DOCKED);
    const heard: boolean[] = [];
    const asked: Asked = {
      open: true,
      byRequest: true,
      dialog: true,
      onOpenChange: (open) => {
        heard.push(open);
      },
    };
    const { root } = mounted();
    await drawn(root, asked);
    await escapeOn(labelled("Search"));
    await escapeOn(labelled("In a dialog"));
    await escapeOn(labelled("Chat box"));
    const kept = { placed: placed(), heard: [...heard] };
    await escapeOn(note());
    expect({ kept, heard }).toStrictEqual({
      kept: { placed: "card", heard: [] },
      heard: [false],
    });
  });

  it("follows the window alone as it narrows to a phone's, the card's width unchanged", async () => {
    windowOf(...DOCKED);
    const { root } = mounted();
    await drawn(root, { open: true, byRequest: true });
    const docked = placed();
    vi.stubGlobal("innerWidth", 600);
    await act(async () => {
      window.dispatchEvent(new Event("resize"));
      await settled();
    });
    expect({ docked, phone: placed() }).toStrictEqual({
      docked: "card",
      phone: "sheet",
    });
  });

  it("is never a sheet over a docked chat on a laptop's window, however much the page needs beside it", async () => {
    // The audit trail's table, 952px whole, beside a docked chat on 1280.
    windowOf(1280, 606);
    const { root } = mounted();
    await drawn(root, { open: true, byRequest: true, pageMinWidth: 952 });
    expect(placed()).toBe("card");
  });

  it("does not take the card for a panel left to the frame until the page's button shows it, and gives focus back as it closes", async () => {
    windowOf(...DOCKED);
    const { root } = mounted();
    await drawn(root, {});
    const first = placed();
    const toggle = document.querySelector("button");
    await act(async () => {
      toggle?.focus();
      toggle?.click();
      await settled();
    });
    const shown = placed();
    await act(async () => {
      cardClose()?.click();
      await settled();
    });
    expect({
      first,
      shown,
      closed: placed(),
      focus: document.activeElement === toggle,
    }).toStrictEqual({
      first: "none",
      shown: "card",
      closed: "none",
      focus: true,
    });
  });

  it("gives no focus back to its opener as the page leaves with it open in the card, as a link in it goes elsewhere", async () => {
    windowOf(...DOCKED);
    const { root } = mounted();
    await drawn(root, {});
    const toggle = document.querySelector<HTMLElement>("[data-page] button");
    await act(async () => {
      toggle?.focus();
      toggle?.click();
      await settled();
    });
    const shown = placed();
    await act(async () => {
      note()?.focus();
      await settled();
    });
    await drawn(root, { shown: false });
    expect({
      shown,
      gone: placed(),
      opener: document.activeElement === toggle,
    }).toStrictEqual({ shown: "card", gone: "none", opener: false });
  });

  it.each([
    ["beside the page", 1440, "beside"],
    ["into a sheet", 390, "sheet"],
  ] as const)(
    "takes focus from the card's close on into the panel as it moves %s open",
    async (_where, across, where) => {
      windowOf(...DOCKED);
      const { root } = mounted();
      await drawn(root, { open: false, byRequest: true });
      await drawn(root, { open: true, byRequest: true });
      const onClose = document.activeElement === cardClose();
      await resizedTo(across);
      expect({
        onClose,
        placed: placed(),
        inPanel: document.activeElement === note(),
      }).toStrictEqual({ onClose: true, placed: where, inPanel: true });
    }
  );

  it("takes focus from the sheet's close to the card's as a sheet becomes the card, and keeps it where it was in the panel", async () => {
    windowOf(390);
    const { root } = mounted();
    await drawn(root, { open: true, byRequest: true });
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>("[data-slot=sheet-close]")
        ?.focus();
      await settled();
    });
    await resizedTo(...DOCKED);
    const fromSheetClose = {
      placed: placed(),
      onClose: document.activeElement === cardClose(),
    };
    await resizedTo(390);
    await act(async () => {
      note()?.focus();
      await settled();
    });
    await resizedTo(...DOCKED);
    expect({
      fromSheetClose,
      fromPanel: {
        placed: placed(),
        inNote: document.activeElement === note(),
      },
    }).toStrictEqual({
      fromSheetClose: { placed: "card", onClose: true },
      fromPanel: { placed: "card", inNote: true },
    });
  });

  it("gives the card back to the page as another page comes while a panel is open in it, and takes it for that page's own when asked", async () => {
    windowOf(...DOCKED);
    const { root } = mounted();
    await drawn(root, { open: true, byRequest: true, which: "first" });
    const first = placed();
    await drawn(root, { open: false, byRequest: true, which: "second" });
    const next = {
      placed: placed(),
      inert: document.querySelector("[data-page]")?.closest("[inert]") !== null,
    };
    await drawn(root, { open: true, byRequest: true, which: "second" });
    expect({ first, next, asked: placed() }).toStrictEqual({
      first: "card",
      next: { placed: "none", inert: false },
      asked: "card",
    });
  });

  it("does not cover the page on a phone's first look, though the page opens with it open", async () => {
    windowOf(390);
    const { root } = mounted();
    await drawn(root, { open: true });
    const first = placed();
    await drawn(root, { open: false });
    await drawn(root, { open: true });
    expect({ first, asked: placed() }).toStrictEqual({
      first: "none",
      asked: "sheet",
    });
  });

  it("is a sheet on a phone's first look when it is open only at the person's request, as by a link", async () => {
    windowOf(390);
    const { root } = mounted();
    await drawn(root, { open: true, byRequest: true });
    expect(placed()).toBe("sheet");
  });

  it("stays in sight while open at the person's request as the card narrows and widens, and tells the page when its sheet closes", async () => {
    windowOf(1440);
    const heard: boolean[] = [];
    const asked: Asked = {
      open: true,
      byRequest: true,
      onOpenChange: (open) => {
        heard.push(open);
      },
    };
    const { root } = mounted();
    await drawn(root, asked);
    const wide = placed();
    // A window narrowed to a small one's: the card, the whole window, too
    // narrow for both.
    await resizedTo(780);
    const narrowed = placed();
    await resizedTo(1440);
    const widened = placed();
    await resizedTo(780);
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await settled();
    });
    expect({ wide, narrowed, widened, heard }).toStrictEqual({
      wide: "beside",
      narrowed: "sheet",
      widened: "beside",
      heard: [false],
    });
  });

  it("does not become a sheet over the page as the card narrows under it", async () => {
    windowOf(1280);
    const { root } = mounted();
    await drawn(root, { open: true });
    const wide = placed();
    await resizedTo(640);
    expect({ wide, narrowed: placed() }).toStrictEqual({
      wide: "beside",
      narrowed: "none",
    });
  });

  it("is closed on a narrow card until the page opens it, and tells the page as it closes", async () => {
    windowOf(600);
    const { root } = mounted();
    await drawn(root, {});
    const unset = placed();
    const heard: boolean[] = [];
    const onOpenChange = (open: boolean) => {
      heard.push(open);
    };
    await drawn(root, { open: false, onOpenChange });
    await drawn(root, { open: true, onOpenChange });
    const opened = placed();
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await settled();
    });
    expect({ unset, opened, heard }).toStrictEqual({
      unset: "none",
      opened: "sheet",
      heard: [false],
    });
  });

  it("is a sheet where the page's content would have less than it needs beside it", async () => {
    // 1000 across: 580 left beside the panel's 420.
    cardOf(1000);
    const { root } = mounted();
    await drawn(root, { pageMinWidth: 600 });
    const crowded = placed();
    await drawn(root, { pageMinWidth: 560 });
    expect({ crowded, room: placed() }).toStrictEqual({
      crowded: "none",
      room: "beside",
    });
  });

  it("stays as the page says, open or closed, beside the page", async () => {
    cardOf(1200);
    const { root } = mounted();
    await drawn(root, { open: false });
    const closed = placed();
    await drawn(root, { open: true });
    expect({ closed, open: placed() }).toStrictEqual({
      closed: "none",
      open: "beside",
    });
  });

  it("keeps the person's choice for the next page that leaves it to the frame", async () => {
    windowOf(1440);
    const { root } = mounted();
    await drawn(root, {});
    // The person hides it with the page's own button.
    await act(async () => {
      document.querySelector("button")?.click();
      await settled();
    });
    // The next page leaves it to the frame too.
    await drawn(root, { shown: false });
    await drawn(root, {});
    expect(placed()).toBe("none");
  });

  it("keeps no choice for the next page when the person closes a panel its page opened", async () => {
    windowOf(600);
    const { root } = mounted();
    await drawn(root, { open: false, byRequest: true });
    await drawn(root, { open: true, byRequest: true });
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await settled();
    });
    await resizedTo(1440);
    await drawn(root, { shown: false });
    await drawn(root, {});
    expect(placed()).toBe("beside");
  });

  // Narrowed again, one open at the person's request is its sheet again;
  // one left to the frame does not cover the page on its own.
  it.each([
    ["open at the person's request", { open: true, byRequest: true }, "sheet"],
    ["left to the frame and shown by the page's button", {}, "none"],
  ])(
    "keeps a panel %s drawn as it moves between beside the page and its sheet, what was typed in it and focus with it",
    async (_, asked: Asked, again: string) => {
      windowOf(390);
      const { root } = mounted();
      await drawn(root, asked);
      if (placed() === "none") {
        await act(async () => {
          document.querySelector("button")?.click();
          await settled();
        });
      }
      const first = note();
      await act(async () => {
        if (first !== null) {
          first.value = "kept";
          first.focus();
        }
        await settled();
      });
      const narrow = placed();
      await resizedTo(1440);
      const wide = {
        placed: placed(),
        same: note() === first,
        value: note()?.value,
        focused: document.activeElement === first,
      };
      await resizedTo(390);
      expect({
        narrow,
        wide,
        narrowAgain: placed(),
      }).toStrictEqual({
        narrow: "sheet",
        wide: { placed: "beside", same: true, value: "kept", focused: true },
        narrowAgain: again,
      });
    }
  );
});

/** A chat with two panels: who it is with, and a document written in it. */
const Two = ({
  who,
  document: read,
  onWho,
}: {
  who: boolean;
  document: boolean;
  onWho: (open: boolean) => void;
}) => (
  <I18nProvider i18n={i18n}>
    <SidebarProvider>
      <PageWithPanel>
        <PagePanel label="Who" onOpenChange={onWho} open={who}>
          <span>Who it is</span>
        </PagePanel>
        <PagePanel byRequest label="Document" open={read} width={640}>
          <span>The document</span>
        </PagePanel>
      </PageWithPanel>
    </SidebarProvider>
  </I18nProvider>
);

/** What the panel beside the page says. */
const seen = () =>
  document.querySelector('[data-slot="app-shell-page-panel"]')?.textContent ??
  "";

describe("two panels on one page", () => {
  let root: Root | undefined;
  const show = async (
    who: boolean,
    read: boolean,
    onWho = vi.fn<(open: boolean) => void>()
  ) => {
    await act(async () => {
      if (root === undefined) {
        const host = document.createElement("div");
        document.body.append(host);
        root = createRoot(host);
      }
      root.render(<Two document={read} onWho={onWho} who={who} />);
      await settled();
    });
    return onWho;
  };
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", Watching);
    windowOf(1920);
  });
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("draws the one opened last, and closes the one it opens over", async () => {
    await show(true, false);
    expect(seen()).toBe("Who it is");
    const onWho = await show(true, true);
    expect(seen()).toBe("The document");
    expect(onWho).toHaveBeenCalledWith(false);
    await show(false, true);
    await show(true, true);
    expect(seen()).toBe("Who it is");
  });
});
