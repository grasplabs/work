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
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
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
// where the page keeps room beside it; a sheet from the end where it would
// not: where the card less the panel leaves the page's column under its
// least (`pageMinWidth`; more for a page such as a table that must stay
// whole). The page keeps its panel's state and draws its own button to
// show it:
//
//   const [open, setOpen] = useState(true);
//   <PagePanel label={t`Details`} open={open} onOpenChange={setOpen}>
//     <SidePanel aria-label={t`Details`}>…</SidePanel>
//   </PagePanel>
//
// Or it leaves the state to the frame, and its button reads and sets what
// shows (`usePagePanelShown`): the panel beside the page, or the sheet.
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
  /** Where focus lands as its sheet closes (`PagePanel`'s `finalFocus`). */
  finalFocus: () => HTMLElement | null | undefined;
  /** The least the page's own column needs beside the panel, in pixels. */
  pageMinWidth: number;
  change: (open: boolean) => void;
}

/** The frame's seat: where the panel is drawn, how it stands there, and how a page claims it. */
interface Seat {
  host: HTMLElement | null;
  placement: SidePanelPlacement;
  /** Whether the panel shows: beside the page, or its sheet open. */
  shown: boolean;
  /** Shows or hides it, as the person asked: in the sheet where the card is narrow. */
  show: (shown: boolean) => void;
  claim: (claim?: Claim) => void;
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

/** How wide the card's room is, followed as the window and the sidebar change it. */
const useWidth = (element: RefObject<HTMLElement | null>): number => {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const at = element.current;
    if (at === null) {
      return holdNothing;
    }
    const read = () => {
      setWidth(at.getBoundingClientRect().width);
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(at);
    return () => {
      observer.disconnect();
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
  // The panel's close beside the page, clear of the chat's button the frame
  // lays over the card's end at the bar's height (app-frame.tsx): past the
  // button's end inset and the button, less the panel bar's own end padding.
  closeClearOfChat: {
    marginInlineEnd: `calc(${size.appShellPageInline} - (${size.sidebarIconButton} - ${size.sidebarIcon}) / 2 + ${size.sidebarIconButton} + ${space["1"]} - ${space["2"]})`,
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
 * The page's column (`children`) and its side panel, when a page in it
 * claims one. One group always, the page its first panel, so the panel
 * coming and going never draws the page anew: it keeps its scroll place
 * and what was typed in it.
 */
export const PageWithPanel = ({
  chatButtonRoom = false,
  chatButton,
  children,
}: {
  /** Whether the page's bar keeps room at its end for the chat's button. */
  chatButtonRoom?: boolean;
  /** Whether the frame draws the chat's button over the card's top end, the chat open or not. */
  chatButton?: boolean;
  children: ReactNode;
}) => {
  const body = useRef<HTMLDivElement>(null);
  const width = useWidth(body);
  // Where the panel is drawn: one element for as long as the frame is, moved
  // into whichever seat is drawn, beside the page or in the sheet, so the
  // panel is never drawn anew as the card narrows or widens: what was
  // picked, typed or under way in it stays.
  // oxlint-disable-next-line react/hook-use-state -- made once, never set
  const [host] = useState(createHost);
  // Whether a seat holds it, and what had focus in it as it moved.
  const [seated, setSeated] = useState(false);
  const held = useRef<Element | null>(null);
  const [claim, setClaim] = useState<Claim>();
  // What the person last chose, kept from page to page.
  const [own, setOwn] = useState<boolean>();
  const narrow = claim !== undefined && isNarrow(width, claim.pageMinWidth);
  // Unset by the page, open beside a page with room, and never a sheet on
  // its own: it would cover the page.
  const open = claim !== undefined && (claim.open ?? own ?? true);
  const { asked, ask } = useAskedOpen(claim?.page, open, narrow);
  // A panel open only at the person's request is where they can see it
  // for as long as it is open: beside a page with room, else its sheet,
  // whenever and however the card narrowed.
  const sheetOpen = claim?.byRequest === true ? open && narrow : asked;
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
  // Drawn while a seat holds it or is about to: as it moves, the page's
  // panel stays drawn in it.
  const drawn = seated || (narrow ? sheetOpen : open);
  return (
    <SeatContext
      // oxlint-disable-next-line react/jsx-no-constructed-context-values -- compiled
      value={{
        host: drawn ? host : null,
        placement: narrow ? "sheet" : "beside",
        shown: narrow ? sheetOpen : open,
        show: setOpen,
        claim: setClaim,
        underChatButton: chatButton === true && !narrow,
      }}
    >
      <div ref={body} {...stylex.props(styles.body)}>
        <div
          {...stylex.props(
            styles.page,
            chatButtonRoom && styles.chatButtonRoom
          )}
        >
          {children}
        </div>
        {open && !narrow ? (
          <div data-slot="app-shell-page-panel" {...stylex.props(styles.panel)}>
            {seat}
          </div>
        ) : null}
      </div>
      {narrow ? (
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
 * Whether the page's panel shows, beside the page or in its sheet, and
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
 * A page panel's head: SidePanelHeader, whose close stays clear of the
 * frame's chat button where that lies over the panel's top end. There the
 * close is the last of the bar's actions, moved off the button; elsewhere
 * it is the header's own (in the sheet, the sheet's).
 */
export const PagePanelHeader = ({
  actions,
  onClose,
  ...header
}: SidePanelHeaderProps) => {
  const { t } = useLingui();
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
            aria-label={t({
              message: "Close",
              context: "close a dialog or panel",
            })}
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
 * The page's side panel, seated by the frame. `open` is the page's own
 * state: it shows the panel beside a page with room at once, and in a
 * sheet only when it turns true there (the page's own button), so a page
 * opening with its panel open does not cover itself on a phone. Left out,
 * the frame shows it beside a page with room, keeps it closed where it
 * would be a sheet, and keeps what the person chose for the next page.
 * With `byRequest`, the panel is open only at the person's request (a
 * press, or a link naming what it shows): open, it shows wherever there is
 * room, beside the page or as its sheet, as the page comes and as the card
 * narrows or widens, until the page closes it or the person closes the
 * sheet. `finalFocus` names where focus lands as the sheet closes, where
 * what opened it may be gone (the sheet's own default otherwise).
 * `onOpenChange` hears the frame close it (the sheet closed). `pageMinWidth`
 * is the least the page's own column needs beside the panel, in pixels
 * (`PAGE_MIN_WIDTH` unless the page needs more): on a card narrower than
 * that and the panel, the panel is a sheet.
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
