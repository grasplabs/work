import { appShellVars } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01.stylex";
import { Button } from "@grasp-os/ui/components/button";
import { Sheet, SheetContent } from "@grasp-os/ui/components/sheet";
import { SidePanelPlacementProvider } from "@grasp-os/ui/components/side-panel";
import type { SidePanelPlacement } from "@grasp-os/ui/components/side-panel";
import { useI18n } from "@grasp-os/ui/lib/i18n";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import {
  createContext,
  use,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";

// A page's own side panel (the Inbox's inspector, a note's details in the
// Brain, an integration's facts), which the frame seats as the reference's
// App shell does (#2503's grasp/app-shell `pagePanel`): beside the page in
// the same card, 420px wide, flush with the card's end and foot from the
// top of the page's bar, a hairline at its start, on the card's ground,
// where the page keeps room beside it. Where it would not (the card less
// the panel leaves the page's column under its least, `pageMinWidth`; more
// for a page such as a table that must stay whole), it stands where the
// sheet would open: over the app in a sheet from the end only where the
// window is that narrow too (a phone, a small window); where only the card
// is (a chat docked beside it), in the card in the page's place, over
// nothing, the chat beside it in reach, the page back as it closes. The
// page keeps its panel's state and draws its own button to show it:
//
//   const [open, setOpen] = useState(true);
//   <PagePanel label={t`Details`} open={open} onOpenChange={setOpen}>
//     <SidePanel aria-label={t`Details`}>…</SidePanel>
//   </PagePanel>
//
// Or it leaves the state to the frame, and its button reads and sets what
// shows (`usePagePanelShown`): the panel beside the page, in the card, or
// the sheet.
//
// The page draws nothing in its own column for it.

/** What a page asks of the frame for its panel. */
interface Claim {
  /** The page claiming it, so the next page's claim starts afresh. */
  page: string;
  label: string;
  open: boolean | undefined;
  /** Whether it is open only at the person's request (`PagePanel`'s `byRequest`). */
  byRequest: boolean;
  /** Where focus lands as its sheet or its place in the card closes (`PagePanel`'s `finalFocus`). */
  finalFocus: () => HTMLElement | null | undefined;
  /** The least the page's own column needs beside the panel, in pixels. */
  pageMinWidth: number;
  change: (open: boolean) => void;
}

/** The frame's seat: where the panel is drawn, how it stands there, and how a page claims it. */
interface Seat {
  host: HTMLElement | null;
  placement: SidePanelPlacement;
  /** Whether the panel shows: beside the page, in the card, or its sheet open. */
  shown: boolean;
  /** Shows or hides it, as the person asked: in the card or the sheet where the card is narrow. */
  show: (shown: boolean) => void;
  claim: (claim?: Claim) => void;
}

const SeatContext = createContext<Seat | undefined>(undefined);

// The panel's width, the reference's inspector's (#2503's `--grasp-inspector-width`).
const PANEL_FIRST = 420;
/**
 * The least a page's column keeps beside the panel, in pixels, unless the
 * page asks for more. The reference (#2503) seats its panel beside the
 * page from a window of 892px; under 1024px this frame's card is the whole
 * window (the sidebar a sheet), so 892 less the panel's first width puts
 * the switch at the same window.
 */
export const PAGE_MIN_WIDTH = 892 - PANEL_FIRST;

/** What an effect with nothing to undo returns. */
const holdNothing = () => {
  // Nothing was started.
};

/** How wide the card's room and the window are. */
interface Widths {
  card: number;
  window: number;
}

/** How wide the card's room and the window are, followed as the window, the sidebar and a docked chat change them. */
const useWidth = (element: RefObject<HTMLElement | null>): Widths => {
  const [width, setWidth] = useState<Widths>({ card: 0, window: 0 });
  useLayoutEffect(() => {
    const at = element.current;
    if (at === null) {
      return holdNothing;
    }
    const read = () => {
      const card = at.getBoundingClientRect().width;
      const { innerWidth } = window;
      setWidth((before) =>
        before.card === card && before.window === innerWidth
          ? before
          : { card, window: innerWidth }
      );
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(at);
    window.addEventListener("resize", read);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", read);
    };
  }, [element]);
  return width;
};

/** Whether the panel goes in a sheet: beside it, on a card of `width`, the page would have less than `pageMinWidth`. */
const isNarrow = (width: number, pageMinWidth: number): boolean =>
  width - PANEL_FIRST < pageMinWidth;

/** What the sheet last saw of the page's claim. */
interface Seen {
  page: string | undefined;
  open: boolean;
  narrow: boolean;
  asked: boolean;
}

/**
 * Whether the sheet is open: only once it is asked open on a narrow card,
 * as the reference's is: by the page, its `open` turning true there, or by
 * the person (`ask`). A page's first `open`, on a phone's first look or as
 * it comes, and a panel open beside the page when the card narrows, never
 * cover the page with a sheet.
 */
const useAskedOpen = (
  page: string | undefined,
  open: boolean,
  narrow: boolean
): { asked: boolean; ask: (asked: boolean) => void } => {
  const [seen, setSeen] = useState<Seen>({
    page,
    open,
    narrow,
    asked: false,
  });
  if (seen.page !== page || seen.open !== open || seen.narrow !== narrow) {
    setSeen({
      page,
      open,
      narrow,
      asked: seen.page === page && open && narrow && !seen.open && seen.narrow,
    });
  }
  return {
    asked: seen.asked && open && narrow,
    ask: (asked) => {
      setSeen((before) => ({ ...before, asked }));
    },
  };
};

const styles = stylex.create({
  // The page's room under the banner: the page's column, then its panel.
  body: { display: "flex", flexGrow: 1, minHeight: 0 },
  // The page's column.
  page: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
  },
  // Room at the page bar's end for the chat's button, which the frame lays
  // over the card's end at the bar's height (app-frame.tsx).
  chatButtonRoom: { [appShellVars.barEndRoom]: size.sidebarIconButton },

  // The page's column while the panel takes the card in its place: kept,
  // so the page is as it was when the panel closes.
  away: { display: "none" },
  // In the card in place of the page, where only the card is too narrow
  // for both (a chat docked beside it): the close at its top end, as a
  // sheet's.
  inCard: {
    position: "relative",
    display: "grid",
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
    backgroundColor: colors.sidebarCard,
  },
  inCardClose: {
    position: "absolute",
    insetBlockStart: space["3"],
    insetInlineEnd: space["3"],
    zIndex: 1,
  },
  // In the page's card, at its end, flush with its end and foot: a hairline
  // at its start, on the card's ground.
  panel: {
    flexShrink: 0,
    boxSizing: "border-box",
    width: `${PANEL_FIRST}px`,
    maxWidth: "100%",
    minHeight: 0,
    borderInlineStartWidth: size.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: {
      default: colors.sidebarBorder,
      "@media (forced-colors: active)": "CanvasText",
    },
    backgroundColor: colors.sidebarCard,
  },
  // The whole of the place the frame gives, so the panel lays itself out in it.
  host: { display: "grid", height: "100%", minHeight: 0 },
});

/** The element the page's panel is drawn in, filling the seat it is in. */
const createHost = (): HTMLElement => {
  const host = document.createElement("div");
  const { className } = stylex.props(styles.host);
  host.className = className ?? "";
  return host;
};

/**
 * Where the claimed panel stands on a card and window `width` across, and
 * whether it shows there, with the person's choice `own` for a panel the
 * page leaves to the frame.
 */
const usePlace = (
  claim: Claim | undefined,
  width: Widths,
  own: boolean | undefined
) => {
  const narrow =
    claim !== undefined && isNarrow(width.card, claim.pageMinWidth);
  // The window too narrow for both, a phone or a small window: the panel
  // is a sheet over it. Otherwise only the card is (a chat docked beside
  // it), and the panel takes the card in the page's place, the chat
  // beside it still in reach.
  const small = narrow && isNarrow(width.window, claim.pageMinWidth);
  // Unset by the page, open beside a page with room, and never a sheet on
  // its own: it would cover the page.
  const open = claim !== undefined && (claim.open ?? own ?? true);
  const { asked, ask } = useAskedOpen(claim?.page, open, narrow);
  // A panel open only at the person's request is where they can see it
  // for as long as it is open: beside a page with room, else its sheet,
  // whenever and however the card narrowed.
  const sheetOpen = claim?.byRequest === true ? open && narrow : asked;
  return { narrow, small, open, sheetOpen, ask };
};

/**
 * The seats' one element for the panel, `host`, and the place in a seat
 * it moves into (`seat`): focus in it as it moves stays in it. `seated`
 * says whether a seat holds it.
 */
const useSeat = (host: HTMLElement) => {
  const [seated, setSeated] = useState(false);
  const held = useRef<Element | null>(null);
  const seat = (
    <div
      ref={(slot) => {
        if (slot === null) {
          return holdNothing;
        }
        if (host.parentElement !== slot) {
          slot.append(host);
        }
        // Focus in the panel as it moved stays in it.
        const back = held.current;
        held.current = null;
        if (back instanceof HTMLElement && host.contains(back)) {
          back.focus({ preventScroll: true });
        }
        setSeated(true);
        return () => {
          const active = document.activeElement;
          held.current =
            active !== null && host.contains(active) ? active : null;
          setSeated(false);
        };
      }}
      {...stylex.props(styles.host)}
    />
  );
  return { seat, seated };
};

/** The panel in the card in the page's place, with a close at its top end, as a sheet's. */
const InCard = ({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
}) => {
  const { close } = useI18n().sheet;
  return (
    <section
      aria-label={label}
      data-slot="app-shell-page-in-card"
      {...stylex.props(styles.inCard)}
    >
      {children}
      <span {...stylex.props(styles.inCardClose)}>
        <Button
          aria-label={close}
          onClick={onClose}
          size="icon-xs"
          variant="ghost"
        >
          <Icon icon={XIcon} />
        </Button>
      </span>
    </section>
  );
};

/**
 * Focus as the panel takes the card in the page's place, as a sheet's: into
 * the panel as it comes, unless it is there already; back, as it goes,
 * where the page says (`finalFocus`), else to what last had it on the page
 * before: not a menu's item, gone with its menu as the panel came (the
 * menu's button has it back).
 */
const useInCardFocus = (
  inCard: boolean,
  host: HTMLElement,
  claim: Claim | undefined
) => {
  const latest = useRef(claim);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    latest.current = claim;
  }, [claim]);
  useEffect(() => {
    const heard = (event: FocusEvent) => {
      const { target } = event;
      if (
        target instanceof Element &&
        !host.contains(target) &&
        target.closest("[role=menu]") === null
      ) {
        opener.current = target;
      }
    };
    document.addEventListener("focusin", heard);
    return () => {
      document.removeEventListener("focusin", heard);
    };
  }, [host]);
  useEffect(() => {
    if (!inCard) {
      return holdNothing;
    }
    const before = opener.current;
    const active = document.activeElement;
    if (active === null || !host.contains(active)) {
      host
        .querySelector<HTMLElement>(
          "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])"
        )
        ?.focus({ preventScroll: true });
    }
    return () => {
      const now = document.activeElement;
      if (now !== null && now !== document.body && now.isConnected) {
        return;
      }
      const back = latest.current?.finalFocus() ?? before;
      if (back instanceof HTMLElement && back.isConnected) {
        back.focus({ preventScroll: true });
      }
    };
  }, [inCard, host]);
};

/**
 * The page's column (`children`) and its side panel, when a page in it
 * claims one. One group always, the page its first panel, so the panel
 * coming and going never draws the page anew: it keeps its scroll place
 * and what was typed in it.
 */
export const PageWithPanel = ({
  chatButtonRoom = false,
  children,
}: {
  /** Whether the page's bar keeps room at its end for the chat's button. */
  chatButtonRoom?: boolean;
  children: ReactNode;
}) => {
  const body = useRef<HTMLDivElement>(null);
  const width = useWidth(body);
  // Where the panel is drawn: one element for as long as the frame is, moved
  // into whichever seat is drawn, beside the page, in the card or in the
  // sheet, so the
  // panel is never drawn anew as the card narrows or widens: what was
  // picked, typed or under way in it stays.
  // oxlint-disable-next-line react/hook-use-state -- made once, never set
  const [host] = useState(createHost);
  const { seat, seated } = useSeat(host);
  const [claim, setClaim] = useState<Claim>();
  // What the person last chose, kept from page to page.
  const [own, setOwn] = useState<boolean>();
  const { narrow, small, open, sheetOpen, ask } = usePlace(claim, width, own);
  const setOpen = (next: boolean) => {
    // The person's choice for the pages that leave it to the frame: not
    // a page's own, such as a source closed.
    if (claim?.open === undefined) {
      setOwn(next);
    }
    // Where the card is narrow, the person's choice is the sheet.
    if (narrow) {
      ask(next);
    }
    claim?.change(next);
  };
  // Drawn while a seat holds it or is about to: as it moves, the page's
  // panel stays drawn in it.
  const drawn = seated || (narrow ? sheetOpen : open);
  // In the card in the page's place: shown as the sheet would be.
  const inCard = narrow && !small && sheetOpen;
  useInCardFocus(inCard, host, claim);
  return (
    <SeatContext
      // oxlint-disable-next-line react/jsx-no-constructed-context-values -- compiled
      value={{
        host: drawn ? host : null,
        // In the card as in a sheet: the frame's close closes it.
        placement: narrow ? "sheet" : "beside",
        shown: narrow ? sheetOpen : open,
        show: setOpen,
        claim: setClaim,
      }}
    >
      <div ref={body} {...stylex.props(styles.body)}>
        <div
          {...stylex.props(
            styles.page,
            chatButtonRoom && styles.chatButtonRoom,
            inCard && styles.away
          )}
        >
          {children}
        </div>
        {open && !narrow ? (
          <div data-slot="app-shell-page-panel" {...stylex.props(styles.panel)}>
            {seat}
          </div>
        ) : null}
        {inCard && claim !== undefined ? (
          <InCard
            label={claim.label}
            onClose={() => {
              setOpen(false);
            }}
          >
            {seat}
          </InCard>
        ) : null}
      </div>
      {small && claim !== undefined ? (
        <Sheet onOpenChange={setOpen} open={sheetOpen}>
          <SheetContent
            aria-label={claim.label}
            finalFocus={() => claim.finalFocus() ?? undefined}
          >
            {seat}
          </SheetContent>
        </Sheet>
      ) : null}
    </SeatContext>
  );
};

/**
 * Whether the page's panel shows, beside the page, in the card or in its sheet, and
 * how the page's own button shows or hides it: one state, the frame's, so
 * the button never says the panel is open while it isn't. For a page that
 * leaves `open` to the frame.
 */
export const usePagePanelShown = (): {
  shown: boolean;
  show: (shown: boolean) => void;
} => {
  const seat = use(SeatContext);
  return {
    shown: seat?.shown ?? false,
    show: (shown) => {
      seat?.show(shown);
    },
  };
};

/**
 * The page's side panel, seated by the frame. `open` is the page's own
 * state: it shows the panel beside a page with room at once, and where
 * there is none (in the card in the page's place, or a sheet on a narrow
 * window) only when it turns true there (the page's own button), so a page
 * opening with its panel open does not cover itself. Left out, the frame
 * shows it beside a page with room, keeps it closed where there is none,
 * and keeps what the person chose for the next page. With `byRequest`, the
 * panel is open only at the person's request (a press, or a link naming
 * what it shows): open, it shows wherever it stands, beside the page, in
 * the card or as its sheet, as the page comes and as the card or window
 * narrows or widens, until the page closes it or the person closes it with
 * the frame's close. `finalFocus` names where focus lands as it closes
 * there, where what opened it may be gone (what had focus before
 * otherwise). `onOpenChange` hears the frame close it. `pageMinWidth` is
 * the least the page's own column needs beside the panel, in pixels
 * (`PAGE_MIN_WIDTH` unless the page needs more): on a card narrower than
 * that and the panel, the panel takes the card, or is a sheet where the
 * window is that narrow too.
 */
export const PagePanel = ({
  label,
  open,
  byRequest = false,
  finalFocus,
  onOpenChange,
  pageMinWidth = PAGE_MIN_WIDTH,
  children,
}: {
  label: string;
  open?: boolean;
  byRequest?: boolean;
  finalFocus?: () => HTMLElement | null | undefined;
  onOpenChange?: (open: boolean) => void;
  pageMinWidth?: number;
  children: ReactNode;
}) => {
  const seat = use(SeatContext);
  const claim = seat?.claim;
  const page = useId();
  // The page's latest handler, so the claim stays one object as the page redraws.
  const heard = useRef(onOpenChange);
  const landing = useRef(finalFocus);
  useEffect(() => {
    heard.current = onOpenChange;
    landing.current = finalFocus;
  }, [onOpenChange, finalFocus]);
  useEffect(() => {
    claim?.({
      page,
      label,
      open,
      byRequest,
      finalFocus: () => landing.current?.(),
      pageMinWidth,
      change: (next) => {
        heard.current?.(next);
      },
    });
  }, [claim, page, label, open, byRequest, pageMinWidth]);
  // Given back as the page leaves, and only then: not between two claims.
  useEffect(
    () => () => {
      claim?.();
    },
    [claim]
  );
  if (seat === undefined || seat.host === null) {
    return null;
  }
  // Drawn where the frame seats it, and told how it stands there: a
  // portal's context is the page's, not the seat's.
  return createPortal(
    <SidePanelPlacementProvider value={seat.placement}>
      {children}
    </SidePanelPlacementProvider>,
    seat.host
  );
};
