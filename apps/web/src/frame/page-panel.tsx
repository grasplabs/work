import { appShellVars } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01.stylex";
import { Button } from "@grasp-os/ui/components/button";
import { Sheet, SheetContent } from "@grasp-os/ui/components/sheet";
import {
  SidePanelHeader,
  SidePanelPlacementProvider,
} from "@grasp-os/ui/components/side-panel";
import type {
  SidePanelHeaderProps,
  SidePanelPlacement,
} from "@grasp-os/ui/components/side-panel";
import { useI18n } from "@grasp-os/ui/lib/i18n";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  radius,
  duration,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { durations } from "@grasp-os/ui/lib/tokens.values";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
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
import type { Dispatch, ReactNode, RefObject, SetStateAction } from "react";
import { createPortal } from "react-dom";

import { usePageAway } from "./header-presence.tsx";

// A page's own side panel (the Inbox's inspector, a note's details in the
// Brain, a connector's facts), which the frame seats as the reference's
// App shell does (#2503's grasp/app-shell `pagePanel`): beside the page in
// the same card, 420px wide, flush with the card's end and foot from the
// top of the page's bar, a hairline at its start, on the card's ground,
// where the page keeps room beside it. Where it would not (the card less
// the panel leaves the page's column under its least, `pageMinWidth`; more
// for a page such as a table that must stay whole), it stands over the
// app in a sheet from the end only where the window itself is narrow (one
// under 892px: a phone, a small window, whatever the page's least); else
// (a chat docked beside the card) in the card in the page's place, over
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
  /** How wide it would like to stand beside the page, in pixels: as wide as the page's column allows. */
  wanted: number;
  change: (open: boolean) => void;
}

/**
 * What the page claims: usually one panel. Where two parts of it each have
 * one (who a chat is with, a document written in it), one is drawn, the one
 * opened last.
 */
interface Claims {
  all: readonly Claim[];
  /** The page part that opened its panel last. */
  latest?: string;
}

const isOpen = ({ open }: Claim): boolean => open !== false;

/** `claims` with what `page` claims now, in its own place among them; without it where it gives it back. */
const withClaim = (
  { all, latest }: Claims,
  page: string,
  claim?: Claim
): Claims => {
  const before = all.find((each) => each.page === page);
  if (claim === undefined) {
    const left = all.filter((each) => each !== before);
    return { all: left, ...(latest === undefined ? {} : { latest }) };
  }
  const opens = isOpen(claim) && (before === undefined || !isOpen(before));
  const last = opens ? page : latest;
  return {
    all:
      before === undefined
        ? [...all, claim]
        : all.map((each) => (each === before ? claim : each)),
    ...(last === undefined ? {} : { latest: last }),
  };
};

/** The claim that is drawn: the one opened last, and, once it is closed, on until another opens. */
const drawnOf = ({ all, latest }: Claims): Claim | undefined => {
  const last = all.find(({ page }) => page === latest);
  return last !== undefined && isOpen(last)
    ? last
    : (all.find(isOpen) ?? last ?? all[0]);
};

/** The frame's seat: where the panel is drawn, how it stands there, and how a page claims it. */
interface Seat {
  host: HTMLElement | null;
  placement: SidePanelPlacement;
  /** Whether the panel shows: beside the page, in the card, or its sheet open. */
  shown: boolean;
  /** Shows or hides it, as the person asked: in the card or the sheet where the card is narrow. */
  show: (shown: boolean) => void;
  claim: Dispatch<SetStateAction<Claims>>;
  /** Whose claim is drawn. */
  page: string | undefined;
  /** Whether the frame's chat button lies over the panel's top end: beside the page, while it is drawn. */
  underChatButton: boolean;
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

/** Whether the panel stands elsewhere than beside the page: beside it, on a card of `width`, the page would have less than `pageMinWidth`. */
const isNarrow = (width: number, pageMinWidth: number): boolean =>
  width - PANEL_FIRST < pageMinWidth;

/** How wide a panel stands beside the page: as it asked, as far as the page's column keeps its least. */
const besideWidth = (card: number, { wanted, pageMinWidth }: Claim): number =>
  Math.max(PANEL_FIRST, Math.min(wanted, card - pageMinWidth));

/** What the frame last saw of the page's claim, to tell when it is asked open where the card is narrow. */
interface Seen {
  page: string | undefined;
  open: boolean;
  narrow: boolean;
  asked: boolean;
}

/**
 * Whether the panel shows where the card is narrow (in the card in the
 * page's place, or a sheet): only once it is asked open there, as the
 * reference's sheet is: by the page, its `open` turning true there, or by
 * the person (`ask`). A page's first `open`, on a phone's first look or as
 * it comes, and a panel open beside the page when the card narrows, never
 * cover the page.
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

/**
 * How far in from the card's end its corner buttons stand (the chat's,
 * app-frame.tsx): their icon on the page's edge, their empty rim hanging
 * out past it.
 */
const cornerInsetEnd = `calc(${size.appShellPageInline} - (${size.sidebarIconButton} - ${size.sidebarIcon}) / 2)`;

const styles = stylex.create({
  // The page's room under the banner: the page's column, then its panel.
  body: { position: "relative", display: "flex", flexGrow: 1, minHeight: 0 },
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
  // The page's column while the panel takes the card in its place: out of
  // sight, of reach (`inert`) and of the flow, its box and scroll kept, so
  // the page is as it was when the panel closes.
  away: {
    position: "absolute",
    inset: 0,
    visibility: "hidden",
    pointerEvents: "none",
  },
  // In the card in place of the page, where only the card is too narrow
  // for both (a chat docked beside it): a bar's height free at its top, as
  // the page's, for its close at the end and the sidebar's button at the
  // start when it floats there.
  inCard: {
    position: "relative",
    display: "grid",
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
    paddingBlockStart: size.appShellBar,
    backgroundColor: colors.sidebarCard,
  },
  // Its close on the line of the chat's button at the bar's height.
  inCardClose: {
    position: "absolute",
    insetBlockStart: `calc((${size.appShellBar} - ${size.sidebarIconButton}) / 2)`,
    insetInlineEnd: cornerInsetEnd,
    zIndex: 1,
  },
  // The panel's close beside the page, clear of the chat's button: past the
  // button's end inset and the button, less the panel bar's own end padding.
  closeClearOfChat: {
    marginInlineEnd: `calc(${cornerInsetEnd} + ${size.sidebarIconButton} + ${space["1"]} - ${space["2"]})`,
  },
  // The close of a panel with no head: a page bar's height, and no room.
  headless: {
    position: "sticky",
    insetBlockStart: 0,
    zIndex: 1,
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    alignSelf: "flex-end",
    height: size.appShellBar,
    marginBlockEnd: `calc(-1 * ${size.appShellBar})`,
    paddingInlineEnd: space["3"],
  },
  // What scrolls under the close doesn't show through it.
  ground: {
    display: "flex",
    borderRadius: radius.full,
    backgroundColor: colors.sidebarCard,
  },
  // Before the chat's button, when the frame lays it at the card's end.
  inCardCloseBesideChat: {
    insetInlineEnd: `calc(${cornerInsetEnd} + ${size.sidebarIconButton} + ${space["1"]})`,
  },
  // The panel's place beside the page: it opens and closes as the panel
  // slides in from the card's end, the page making room as it comes.
  place: {
    flexShrink: 0,
    width: 0,
    maxWidth: "100%",
    minHeight: 0,
    overflow: "clip",
    transitionProperty: "width",
    transitionDuration: { default: duration.open, [media.reducedMotion]: "0s" },
    transitionTimingFunction: duration.easeDrawer,
  },
  placeOpen: (width: number) => ({ width: `${width}px` }),
  // In the page's card, at its end, flush with its end and foot: a hairline
  // at its start, on the card's ground. As wide in a place still opening.
  panel: {
    boxSizing: "border-box",
    height: "100%",
    minHeight: 0,
    borderInlineStartWidth: size.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: {
      default: colors.sidebarBorder,
      "@media (forced-colors: active)": "CanvasText",
    },
    backgroundColor: colors.sidebarCard,
  },
  panelWidth: (width: number) => ({ width: `${width}px` }),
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
  // The window itself too narrow for a page beside the panel, a phone or a
  // small window, whatever the page's own least: the panel is a sheet over
  // it. Otherwise only the card is (a chat docked beside it), and the
  // panel takes the card in the page's place, the chat beside it in reach.
  const small = narrow && isNarrow(width.window, PAGE_MIN_WIDTH);
  // Unset by the page, open beside a page with room, and never over the
  // page on its own.
  const open = claim !== undefined && (claim.open ?? own ?? true);
  const { asked, ask } = useAskedOpen(claim?.page, open, narrow);
  // A panel open only at the person's request is where they can see it
  // for as long as it is open: beside a page with room, else in the card
  // or its sheet, whenever and however the card narrowed.
  const narrowOpen = claim?.byRequest === true ? open && narrow : asked;
  return { narrow, small, open, narrowOpen, ask };
};

/**
 * The seats' one element for the panel, `host`, and the place in a seat
 * it moves into (`seat`): focus in it as it moves stays in it, and so does
 * where each part of it was scrolled to. `seated` says whether a seat
 * holds it.
 */
const useSeat = (host: HTMLElement) => {
  const [seated, setSeated] = useState(false);
  const held = useRef<Element | null>(null);
  const scrolled = useRef<[Element, number][]>([]);
  const seat = (
    <div
      ref={(slot) => {
        if (slot === null) {
          return holdNothing;
        }
        if (host.parentElement !== slot) {
          slot.append(host);
        }
        for (const [part, top] of scrolled.current) {
          if (host.contains(part)) {
            part.scrollTop = top;
          }
        }
        scrolled.current = [];
        // Focus in the panel as it moved stays in it.
        const back = held.current;
        held.current = null;
        if (back instanceof HTMLElement && host.contains(back)) {
          back.focus({ preventScroll: true });
        }
        setSeated(true);
        // Read as the seat goes, before the panel leaves the page with it.
        return () => {
          const active = document.activeElement;
          held.current =
            active !== null && host.contains(active) ? active : null;
          scrolled.current = [...host.querySelectorAll("*")]
            .filter((part) => part.scrollTop > 0)
            .map((part) => [part, part.scrollTop]);
          setSeated(false);
        };
      }}
      {...stylex.props(styles.host)}
    />
  );
  return { seat, seated };
};

/**
 * The place beside a page, there while its panel is closed too, so that it
 * can open. The panel stands in it from when it is `open` until it has slid
 * out again; on another page it is another place, which stands open from the
 * first.
 */
const Beside = ({
  open,
  width,
  children,
}: {
  open: boolean;
  /** How wide it stands, in pixels. */
  width: number;
  children: ReactNode;
}) => {
  const reduced = useReducedMotion();
  const [stood, setStood] = useState(open);
  if (stood !== open && (open || reduced)) {
    setStood(open);
  }
  const leaves = stood && !open;
  useEffect(() => {
    if (!leaves) {
      return holdNothing;
    }
    const timer = setTimeout(() => {
      setStood(false);
    }, durations.open);
    return () => {
      clearTimeout(timer);
    };
  }, [leaves]);
  return (
    <div
      inert={!open}
      {...stylex.props(styles.place, open && styles.placeOpen(width))}
    >
      {open || stood ? (
        <div
          data-slot="app-shell-page-panel"
          {...stylex.props(styles.panel, styles.panelWidth(width))}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
};

/** What a keyboard reaches in the panel, but for what is disabled, hidden or out of reach. */
const REACHED =
  "button:not(:disabled), [href], input:not(:disabled):not([type=hidden]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])";

/** The first part of `within` a keyboard reaches, if any. */
const firstReached = (within: Element): HTMLElement | undefined =>
  [...within.querySelectorAll<HTMLElement>(REACHED)].find(
    (part) => part.closest("[hidden], [aria-hidden=true], [inert]") === null
  );

/** Whether focus is on nothing: the page's body, or a part gone from it. */
const focusLost = (): boolean => {
  const active = document.activeElement;
  return active === null || active === document.body || !active.isConnected;
};

/** Whether focus is on nothing, or on the page's `column` the panel now hides. */
const focusLeft = (column: HTMLElement | null): boolean => {
  const active = document.activeElement;
  return focusLost() || (active !== null && column?.contains(active) === true);
};

/**
 * The panel in the card in the page's place: its close first, as beside
 * the page, drawn at the top end, on the chat's button's line or before it
 * (`chatToggle`); Escape from inside it closes it, unless what had it
 * answered it. `cardRef` holds the element, which takes focus itself when
 * nothing in it can.
 */
const InCard = ({
  cardRef,
  chatToggle,
  onClose,
  children,
}: {
  cardRef: RefObject<HTMLDivElement | null>;
  chatToggle: boolean;
  onClose: () => void;
  children: ReactNode;
}) => {
  const { close } = useI18n().sheet;
  const keyed = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault();
      onClose();
    }
  };
  return (
    <div
      data-slot="app-shell-page-in-card"
      ref={(element) => {
        cardRef.current = element;
        if (element === null) {
          return holdNothing;
        }
        // Heard on the element itself: the panel is drawn in it through a
        // portal from the page, so React passes its keys on to the page,
        // not here. What a dialog of the panel's draws elsewhere never
        // reaches it.
        element.addEventListener("keydown", keyed);
        return () => {
          element.removeEventListener("keydown", keyed);
          cardRef.current = null;
        };
      }}
      tabIndex={-1}
      {...stylex.props(styles.inCard)}
    >
      <Button
        aria-label={close}
        onClick={onClose}
        size="icon-xs"
        style={[styles.inCardClose, chatToggle && styles.inCardCloseBesideChat]}
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
      {children}
    </div>
  );
};

/** What the frame last saw of where the panel stood. */
interface Stood {
  page: string | undefined;
  shown: boolean;
  inCard: boolean;
}

/**
 * Focus as the panel takes the card in the page's place, as a sheet's.
 * Into it (`card`) only as it opens there, never as an open panel moves
 * between seats, unless focus was on the page it hides. Back as it closes
 * there, on the same page: where the page says (`finalFocus`), else to
 * what last had focus in the page's column (`column`) before, its
 * opener. And kept in the panel as it leaves the card open, from its
 * close.
 */
const useInCardFocus = ({
  stood,
  column,
  card,
  host,
  claim,
}: {
  stood: Stood;
  column: RefObject<HTMLDivElement | null>;
  card: RefObject<HTMLDivElement | null>;
  host: HTMLElement;
  claim: Claim | undefined;
}) => {
  const latest = useRef(claim);
  const opener = useRef<HTMLElement | null>(null);
  const was = useRef(stood);
  useEffect(() => {
    latest.current = claim;
  }, [claim]);
  useEffect(() => {
    const at = column.current;
    if (at === null) {
      return holdNothing;
    }
    const heard = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement) {
        opener.current = event.target;
      }
    };
    at.addEventListener("focusin", heard);
    return () => {
      at.removeEventListener("focusin", heard);
    };
  }, [column]);
  const { page, shown, inCard } = stood;
  useEffect(() => {
    const before = was.current;
    was.current = { page, shown, inCard };
    if (opener.current?.isConnected === false) {
      opener.current = null;
    }
    const wasShown = before.page === page && before.shown;
    const into = card.current;
    if (inCard && into !== null) {
      if (!wasShown || (!before.inCard && focusLeft(column.current))) {
        (firstReached(into) ?? into).focus({ preventScroll: true });
      }
    } else if (wasShown && before.inCard && focusLost()) {
      // Closed in the card: back to its opener. Moved out of it open: on
      // into the panel where it stands now.
      const back = shown
        ? firstReached(host)
        : (latest.current?.finalFocus() ?? opener.current);
      if (back?.isConnected === true) {
        back.focus({ preventScroll: true });
      }
    }
  }, [page, shown, inCard, card, column, host]);
};

/**
 * The page's column (`children`) and its side panel, when a page in it
 * claims one. One group always, the page its first panel, so the panel
 * coming and going never draws the page anew: it keeps its scroll place
 * and what was typed in it.
 */
export const PageWithPanel = ({
  chatButtonRoom = false,
  chatToggle = false,
  children,
}: {
  /** Whether the page's bar keeps room at its end for the chat's button. */
  chatButtonRoom?: boolean;
  /** Whether the frame lays the chat's button at the card's end. */
  chatToggle?: boolean;
  children: ReactNode;
}) => {
  const body = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const width = useWidth(body);
  // Where the panel is drawn: one element for as long as the frame is,
  // moved into whichever seat is drawn, beside the page, in the card or in
  // the sheet, so the panel is never drawn anew as the card or the window
  // narrows or widens: what was picked, typed or under way in it stays.
  // oxlint-disable-next-line react/hook-use-state -- made once, never set
  const [host] = useState(createHost);
  const { seat, seated } = useSeat(host);
  const [claims, setClaims] = useState<Claims>({ all: [] });
  const claim = drawnOf(claims);
  // The one it opened over is closed: closing this one brings nothing back.
  useEffect(() => {
    for (const other of claims.all) {
      if (other !== claim && other.open === true) {
        other.change(false);
      }
    }
  }, [claims, claim]);
  // What the person last chose, kept from page to page.
  const [own, setOwn] = useState<boolean>();
  const { narrow, small, open, narrowOpen, ask } = usePlace(claim, width, own);
  const setOpen = (next: boolean) => {
    // The person's choice for the pages that leave it to the frame: not
    // a page's own, such as a source closed.
    if (claim?.open === undefined) {
      setOwn(next);
    }
    // Where the card is narrow, the person's choice is the card's or the
    // sheet's.
    if (narrow) {
      ask(next);
    }
    claim?.change(next);
  };
  const shown = narrow ? narrowOpen : open;
  // Drawn while a seat holds it or is about to: as it moves, the page's
  // panel stays drawn in it.
  const drawn = seated || shown;
  // In the card in the page's place where only the card is narrow.
  const inCard = narrow && !small && narrowOpen;
  // The page's own bar goes with it: the frame's floating sidebar button
  // stands in the card's top-start corner meanwhile.
  usePageAway(inCard);
  useInCardFocus({
    stood: { page: claim?.page, shown, inCard },
    column,
    card,
    host,
    claim,
  });
  return (
    <SeatContext
      // oxlint-disable-next-line react/jsx-no-constructed-context-values -- compiled
      value={{
        host: drawn ? host : null,
        // In the card as in a sheet: the frame's close closes it.
        placement: narrow ? "sheet" : "beside",
        shown,
        show: setOpen,
        claim: setClaims,
        page: claim?.page,
        underChatButton: chatToggle && !narrow,
      }}
    >
      <div ref={body} {...stylex.props(styles.body)}>
        <div
          inert={inCard}
          ref={column}
          {...stylex.props(
            styles.page,
            chatButtonRoom && styles.chatButtonRoom,
            inCard && styles.away
          )}
        >
          {children}
        </div>
        {claim === undefined || narrow ? null : (
          <Beside
            key={claims.all[0]?.page}
            open={open}
            width={besideWidth(width.card, claim)}
          >
            {seat}
          </Beside>
        )}
        {inCard ? (
          <InCard
            cardRef={card}
            chatToggle={chatToggle}
            onClose={() => {
              setOpen(false);
            }}
          >
            {seat}
          </InCard>
        ) : null}
      </div>
      {small && claim !== undefined ? (
        <Sheet onOpenChange={setOpen} open={narrowOpen}>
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
 * Whether the page's panel shows, beside the page, in the card or in its
 * sheet, and how the page's own button shows or hides it: one state, the
 * frame's, so the button never says the panel is open while it isn't. For
 * a page that leaves `open` to the frame.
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

/** Whether a frame seats a panel here: not in a chat docked beside a page, which is a panel itself. */
export const useHasPagePanel = (): boolean => use(SeatContext) !== undefined;

/**
 * A page panel's head: SidePanelHeader, whose close stays clear of the
 * frame's chat button where that lies over the panel's top end. There the
 * close is the last of the bar's actions, moved off the button; elsewhere
 * it is the header's own (in the card or the sheet, the frame's).
 */
export const PagePanelHeader = ({
  actions,
  onClose,
  ...header
}: SidePanelHeaderProps) => {
  const { close } = useI18n().sidePanel;
  const under = use(SeatContext)?.underChatButton === true;
  if (!under || onClose === undefined) {
    return <SidePanelHeader actions={actions} onClose={onClose} {...header} />;
  }
  return (
    <SidePanelHeader
      actions={
        <>
          {actions}
          <Button
            aria-label={close}
            onClick={onClose}
            size="icon-xs"
            style={styles.closeClearOfChat}
            variant="ghost"
          >
            <Icon icon={XIcon} />
          </Button>
        </>
      }
      {...header}
    />
  );
};

/**
 * The close of a panel with no head: over its top end, whatever scrolls
 * under it. None in the card or the sheet, whose own closes it.
 */
export const PagePanelClose = ({ onClose }: { onClose: () => void }) => {
  const { close } = useI18n().sidePanel;
  return use(SeatContext)?.placement === "beside" ? (
    <div {...stylex.props(styles.headless)}>
      <span {...stylex.props(styles.ground)}>
        <Button
          aria-label={close}
          onClick={onClose}
          size="icon"
          variant="ghost"
        >
          <Icon icon={XIcon} />
        </Button>
      </span>
    </div>
  ) : null;
};

/**
 * What the panel in `host` shows: as it closes what it last showed, until it
 * is gone. A page has nothing more to put in it by then: what was open in it
 * isn't. Focus leaves it at once, as if it were gone already, so that the page
 * can tell and give it back.
 */
const Shown = ({
  host,
  open,
  children,
}: {
  host: HTMLElement;
  open: boolean;
  children: ReactNode;
}): ReactNode => {
  const [last, setLast] = useState(children);
  if (open && last !== children) {
    setLast(children);
  }
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (!open && active instanceof HTMLElement && host.contains(active)) {
      active.blur();
    }
  }, [host, open]);
  return open ? children : last;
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
 * window is that narrow too. `width` is how wide it would like to stand
 * beside the page, as far as the page keeps that room.
 */
export const PagePanel = ({
  label,
  open,
  byRequest = false,
  finalFocus,
  onOpenChange,
  pageMinWidth = PAGE_MIN_WIDTH,
  width = PANEL_FIRST,
  children,
}: {
  label: string;
  open?: boolean;
  byRequest?: boolean;
  finalFocus?: () => HTMLElement | null | undefined;
  onOpenChange?: (open: boolean) => void;
  pageMinWidth?: number;
  width?: number;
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
    claim?.((claims) =>
      withClaim(claims, page, {
        page,
        label,
        open,
        byRequest,
        finalFocus: () => landing.current?.(),
        pageMinWidth,
        wanted: width,
        change: (next) => {
          heard.current?.(next);
        },
      })
    );
  }, [claim, page, label, open, byRequest, pageMinWidth, width]);
  // Given back as the page leaves, and only then: not between two claims.
  useEffect(
    () => () => {
      claim?.((claims) => withClaim(claims, page));
    },
    [claim, page]
  );
  if (seat === undefined || seat.host === null || seat.page !== page) {
    return null;
  }
  // Drawn where the frame seats it, and told how it stands there: a
  // portal's context is the page's, not the seat's.
  return createPortal(
    <SidePanelPlacementProvider value={seat.placement}>
      <Shown host={seat.host} open={open !== false}>
        {children}
      </Shown>
    </SidePanelPlacementProvider>,
    seat.host
  );
};
