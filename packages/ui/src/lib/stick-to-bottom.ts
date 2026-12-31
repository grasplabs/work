// Stick to bottom: a scroller that follows its end as what it holds grows, as a chat follows an
// answer being written, until the person scrolls up. MessageScroller and Terminal follow with it.
//
//   const stick = createStickToBottom({ threshold: 8 });
//   const disconnect = stick.connect(scroller);
//   stick.scrollToBottom({ behavior: "smooth" });   back to the end, following again
//   stick.release();                                stop following, as for a jump to a message
//
// What the references do, and what is kept here:
// - Only the person lets go: a wheel, a finger moving down the screen, a key up, or focus moving
//   to something out of view in the log (Tab, a screen reader's cursor). A scroll
//   event never does by itself, because the browser scrolls on its own too: it clamps the scroll
//   when what it holds is shorter for a moment (a row drawn again, content-visibility measuring a
//   row), and Safari's own corrections land there. Reading such a scroll as the person's let go of
//   the end in Safari. T3 Code's timeline does the same (timelineViewport.ts releases on input,
//   never on an upward scroll). While the log is changing size, such a scroll is undone at once,
//   before the frame is drawn. Once it has settled (SETTLE), a scroll that lands away from the end
//   came from somewhere else (find in page, a link to a row) and lets go, so Jump to latest shows.
//   Past SETTLE, a row shorter and whole again within one script (no size change left to see) is
//   taken for such a scroll: the one case where the browser's own scroll still lets go.
// - It glides toward the moving end, one write a frame from requestAnimationFrame, as
//   use-stick-to-bottom animates toward it, instead of jumping a line each time the words wrap.
//   Its step is the gap's share for the frame plus the speed the end has been moving at, so a
//   steady stream is followed at its own pace and a burst (a code block, a table) is caught up in
//   a few frames, never past the end. use-stick-to-bottom's spring trails a fast stream by about
//   eleven frames of growth, a line or more. More than a view away, it first stands a view from
//   the end, so no glide is longer than a view.
// - With reduced motion it stands at the end at once, as T3 Code follows without animation then.
// - Away from the end, what the reader looks at stays put while rows above it change size: the
//   first row in view is held where it was, before the frame is drawn, and stays the one held
//   until something else scrolls the log (not when the hold's own scroll comes back as a scroll
//   event): a row just drawn above, still at the browser's guess of its size, is never taken for
//   it. Not while a key takes the reader to the very top: the browser glides there past rows not
//   drawn yet, each measured as it comes, and a hold's scroll would end that glide on the way.
// - What came last can have a place it is read from (`readFrom`): as it grows, the log goes no
//   further than there and lets go, so something taller than the view opens at its head.
//
// Every scroll, resize and command only asks for the next frame; that frame reads the scroller
// once and writes it at most once.

/** Where a log stands. */
export interface StickToBottomState {
  /** New content scrolls into view. */
  following: boolean;
}

/** How it follows. */
export interface StickToBottomOptions {
  /**
   * How close to the end, in pixels, still counts as at the end.
   * @default 24
   */
  threshold?: number;
  /**
   * Whether it follows from the start.
   * @default true
   */
  initial?: boolean;
  /**
   * The scroll at which what came last is to be read from, where it has such a place: growth takes
   * the log no further than there, and it lets go. Asked for each frame it follows.
   */
  readFrom?: (scroller: HTMLElement) => number | undefined;
}

/** What createStickToBottom returns. */
export interface StickToBottom {
  /** Where the log stands now: the same object until something changes. */
  get: () => StickToBottomState;
  /** Calls `listener` whenever `get()` changes, until the returned function runs. */
  subscribe: (listener: () => void) => () => void;
  /** Follows `scroller`'s end, watching it and what it holds, until the returned function runs. */
  connect: (scroller: HTMLElement) => () => void;
  /** Goes to the end and follows again: gliding with `smooth`, unless the reader asked for less motion. */
  scrollToBottom: (options?: { behavior?: ScrollBehavior }) => void;
  /** Stops following, as if the reader scrolled up. */
  release: () => void;
}

/** A frame at 60 frames a second, in milliseconds: the unit the easing is set in. */
const FRAME = 1000 / 60;
/**
 * The share of what is left that a frame at 60 a second closes: the speed is in proportion to the
 * distance, so it catches up harder the further behind it is and never passes the end. A line
 * comes in over about 80ms, a code block landing at once (200px) within about 150ms, a whole view
 * within about 200ms.
 */
const SHARE = 0.4;
/** How much of its last speed the end's speed keeps each frame at 60 a second. */
const KEEP = 0.85;
/** The longest frame the easing counts, in milliseconds: after a stall it does not leap. */
const LONGEST = 100;
/** Pixels short of the end at which a glide stands at the end. */
const CLOSE = 2;
/**
 * How long after its last change of size the log counts as still changing, in milliseconds. While
 * it is, a scroll not the person's is the browser's own correction and is undone; once it has
 * settled, someone moved it on purpose (find in page, a link to a row) and it lets go.
 */
const SETTLE = 1000;
/**
 * How long after a part of the log was put in or taken out a scroll is told that came of it, in
 * milliseconds: the browser tells it with the next frame.
 */
const REDRAWN = 100;

/**
 * How long after the key that goes to the very top, or the last step it took there, the log still
 * counts as on its way, in milliseconds: a key that something in the log took for itself scrolls
 * nothing, and a page busy drawing may leave long gaps between two steps.
 */
const ON_THE_WAY = 1000;

/** What the follower carries from one frame to the next. */
export interface Glide {
  /** Where the end stood when last seen, in pixels from the top, or null when unknown. */
  end: number | null;
  /** When it was last seen, in milliseconds (the frame's time). */
  at: number;
  /** How fast the end has been moving, in pixels a millisecond. */
  speed: number;
}

/** Nothing seen yet. */
export const still: Glide = { end: null, at: 0, speed: 0 };

/**
 * One frame of following, at `now`, `ms` after the frame before: from where the scroller stands
 * (`top`) toward the end (`end`), closing SHARE of the gap a 60th of a second, the next place and
 * what to carry on. The end's speed is how far it moved since it was last seen over how long that
 * was, so a stream that grows a line now and then is followed at its own pace. Never past the end,
 * and the end itself once it is CLOSE.
 */
export const glide = (
  top: number,
  end: number,
  now: number,
  ms: number,
  was: Glide
): { top: number; glide: Glide } => {
  const dt = Math.min(Math.max(ms, 1), LONGEST);
  let speed = 0;
  if (was.end !== null) {
    const since = Math.max(now - was.at, 1);
    const keep = KEEP ** (since / FRAME);
    speed =
      was.speed * keep + (Math.max(0, end - was.end) / since) * (1 - keep);
  }
  const next = { end, at: now, speed };
  const gap = end - top;
  const step = gap * (1 - (1 - SHARE) ** (dt / FRAME)) + speed * dt;
  if (gap - step <= CLOSE) {
    return { top: end, glide: next };
  }
  return { top: top + Math.max(1, step), glide: next };
};

const UP_KEYS = new Set(["ArrowUp", "PageUp", "Home"]);
const DOWN_KEYS = new Set(["ArrowDown", "PageDown", "End"]);

/** Whether a key there types or moves within a control rather than scrolling the log. */
const isControl = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/** Whether something between `target` and the scroller can still scroll up itself. */
const innerScrollsUp = (target: EventTarget | null, scroller: HTMLElement) => {
  for (
    let node = target instanceof Element ? target : null;
    node !== null && node !== scroller;
    node = node.parentElement
  ) {
    if (node.scrollTop > 0 && node.scrollHeight > node.clientHeight) {
      return true;
    }
  }
  return false;
};

/** Where the scroll stands at the end. */
const endOf = (element: HTMLElement) =>
  Math.max(0, element.scrollHeight - element.clientHeight);

/** Where `row` starts, in the scroller's own scroll. */
const offsetOf = (element: HTMLElement, row: Element) =>
  row.getBoundingClientRect().top -
  element.getBoundingClientRect().top +
  element.scrollTop;

/** The row the reader is on, and where it starts. */
interface Pinned {
  row: Element;
  top: number;
  /**
   * The place in its words at the top of the view, and where that stands, where the row starts
   * above it: a log that changes width breaks the row's lines anew, and its start held, the line
   * being read would move.
   */
  line?: { at: Range; node: Node; top: number } | undefined;
}

/** Where `range`, a place between two letters, stands in the scroller's own scroll; none once it stands nowhere. */
const topOfPlace = (element: HTMLElement, range: Range): number | undefined => {
  const rect = range.getBoundingClientRect();
  return rect.height === 0
    ? undefined
    : rect.top - element.getBoundingClientRect().top + element.scrollTop;
};

/** How far into the view the line being read is looked for, in pixels, and the step between two looks. */
const LOOK = { from: 24, to: 96, step: 8 } as const;

/**
 * The place in the words nearest the top of the view, in `row`: a few looks down its middle, as
 * the first may fall between two blocks.
 */
const lineInView = (element: HTMLElement, row: Element): Pinned["line"] => {
  const page = element.ownerDocument;
  const box = element.getBoundingClientRect();
  const x = box.left + box.width / 2;
  for (
    let look: number = LOOK.from;
    look < Math.min(LOOK.to, box.height);
    look += LOOK.step
  ) {
    const found = page.caretPositionFromPoint?.(x, box.top + look);
    const node = found?.offsetNode;
    if (found && node?.nodeType === Node.TEXT_NODE && row.contains(node)) {
      const at = page.createRange();
      at.setStart(node, found.offset);
      at.collapse(true);
      const top = topOfPlace(element, at);
      if (top !== undefined) {
        return { at, node, top };
      }
    }
  }
  return undefined;
};

/**
 * Whether `row` may be the one held: drawn (a hidden row is not), and not one that stands beside
 * what is read (MessageScroller's `aside`: a day line, a way to earlier messages), which rows drawn
 * in under it leave where it was.
 */
const holdable = (row: Element | undefined): boolean =>
  row !== undefined &&
  row.getClientRects().length > 0 &&
  !(row instanceof HTMLElement && row.dataset.aside !== undefined);

/**
 * The first row in view, and where it starts. Found by halving: a few rows read whatever the
 * length; rows not drawn (hidden), and rows beside what is read (`holdable`), are stepped over.
 */
const firstInView = (element: HTMLElement): Pinned | undefined => {
  let rows = element.children;
  while (rows.length === 1 && (rows[0]?.children.length ?? 0) > 0) {
    rows = rows[0]?.children ?? rows;
  }
  const box = element.getBoundingClientRect();
  let low = 0;
  let high = rows.length - 1;
  let found: { row: Element; rect: DOMRect } | undefined;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    let probe = middle;
    while (probe <= high && !holdable(rows[probe])) {
      probe += 1;
    }
    const row = rows[probe];
    if (probe > high || row === undefined) {
      high = middle - 1;
      continue;
    }
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= box.top) {
      low = probe + 1;
    } else {
      found = { row, rect };
      high = middle - 1;
    }
  }
  return found !== undefined && found.rect.top < box.bottom
    ? { row: found.row, top: found.rect.top - box.top + element.scrollTop }
    : undefined;
};

/** Follows a scroller's end as what it holds grows, until the person scrolls up. */
export const createStickToBottom = ({
  threshold = 24,
  initial = true,
  readFrom,
}: StickToBottomOptions = {}): StickToBottom => {
  let state: StickToBottomState = { following: initial };
  const listeners = new Set<() => void>();
  let scroller: HTMLElement | undefined;
  let frame = 0;
  // When the last frame of a run ran; 0 between runs, so a run's first frame counts as one frame.
  let last = 0;
  let motion: Glide = still;
  // Where the follower last left the scroll: a scroll that moved it elsewhere is not its own.
  let rest = 0;
  // The run was asked for (Jump to latest, a sent turn): it starts from where the log stands.
  let asked = false;
  // While reading back: the first row in view and where it stood, kept there as rows above change.
  let pinned: Pinned | undefined;
  // Where the follower's own hold last left the scroll: until something else scrolls it from
  // there, the row it held is still the reader's. Noting the first row in view afresh right after
  // a hold took a row just drawn above, still at its estimated size, and its measuring then moved
  // the reader.
  let held: number | undefined;
  // On its way to the very top by a key: where the scroll last stood, and when. None otherwise.
  let toTop: { from: number; at: number } | undefined;
  // How wide the log was when the row was last noted or held.
  let wide = 0;
  // Released, whether the reader has left the end since: only coming back to it follows again, so
  // a key up pressed at the end does not follow again on its first step.
  let left = false;
  // Released, whether it stands where what came last is read from, and the reader hasn't left it.
  let atHead = false;
  // When something in the log was last put in or taken out.
  let redrawn = Number.NEGATIVE_INFINITY;
  // When the log or what it holds last changed size.
  let changed = Number.NEGATIVE_INFINITY;
  // How tall what it holds was then.
  let tall = 0;
  let reduced: MediaQueryList | undefined;

  const set = (following: boolean) => {
    if (following === state.following) {
      return;
    }
    state = { following };
    for (const listener of listeners) {
      listener();
    }
  };

  const stop = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    last = 0;
    asked = false;
  };

  const pin = (element: HTMLElement) => {
    pinned = firstInView(element);
    held = undefined;
    wide = element.clientWidth;
    if (pinned !== undefined && pinned.top < element.scrollTop) {
      pinned = { ...pinned, line: lineInView(element, pinned.row) };
    }
  };

  /** Where the line being read stands now; none where its words were drawn anew. */
  const lineNow = (element: HTMLElement): number | undefined => {
    const line = pinned?.line;
    return line !== undefined &&
      line.at.startContainer === line.node &&
      element.contains(line.node)
      ? topOfPlace(element, line.at)
      : undefined;
  };

  /**
   * The row in view noted afresh, unless the scroll stands where the follower's own hold left it
   * and the row it held is still in the log.
   */
  const note = (element: HTMLElement) => {
    const kept =
      held !== undefined &&
      Math.abs(element.scrollTop - held) < 1 &&
      pinned !== undefined &&
      element.contains(pinned.row) &&
      holdable(pinned.row);
    if (!kept) {
      pin(element);
    }
  };

  /**
   * Away from the end: the pinned row back where it stood, or, as the log changed width, the line
   * being read in it, before this frame is drawn. Whether it had moved. Nothing is held on the way
   * to the very top.
   */
  const hold = (element: HTMLElement) => {
    if (toTop !== undefined && performance.now() - toTop.at < ON_THE_WAY) {
      return false;
    }
    const row = pinned?.row;
    // A row hidden or turned aside since it was noted stands nowhere: its place would read as a
    // jump of hundreds of pixels.
    if (
      pinned === undefined ||
      row === undefined ||
      !element.contains(row) ||
      !holdable(row)
    ) {
      return false;
    }
    const top = offsetOf(element, row);
    const { line } = pinned;
    const lineTop = lineNow(element);
    const moved =
      line !== undefined &&
      lineTop !== undefined &&
      element.clientWidth !== wide
        ? lineTop - line.top
        : top - pinned.top;
    wide = element.clientWidth;
    pinned = {
      row,
      top,
      line:
        line === undefined || lineTop === undefined
          ? undefined
          : { ...line, top: lineTop },
    };
    if (Math.abs(moved) < 1) {
      return false;
    }
    element.scrollTop += moved;
    held = element.scrollTop;
    return true;
  };

  /** Stands at the end now. */
  const atEnd = (element: HTMLElement) => {
    const end = endOf(element);
    element.scrollTop = end;
    rest = end;
    motion = { end, at: performance.now(), speed: 0 };
  };

  /** Whether the log stands where what came last is read from. */
  const standsAtHead = (element: HTMLElement) => {
    const place = readFrom?.(element);
    return place !== undefined && Math.abs(element.scrollTop - place) <= 1;
  };

  /** Lets go of the end. `holdHead` keeps the draft's head when the follower itself stopped there. */
  const letGo = (element: HTMLElement, holdHead = false) => {
    stop();
    left = endOf(element) - element.scrollTop > threshold;
    atHead = holdHead && standsAtHead(element);
    set(false);
    pin(element);
  };

  /**
   * Where growth stops short of the end: the place what came last is read from, while the log has
   * not gone past it. The reader who asked for the end, or is past it, is not taken back.
   */
  const stopOf = (element: HTMLElement, end: number): number | undefined => {
    const place = asked ? undefined : readFrom?.(element);
    return place !== undefined &&
      end - place > threshold &&
      element.scrollTop <= place + 1
      ? Math.max(0, place)
      : undefined;
  };

  /** One frame: read the scroller once, write it at most once. */
  const tick = (now: number) => {
    frame = 0;
    const element = scroller;
    if (element === undefined) {
      return;
    }
    const top = element.scrollTop;
    const foot = endOf(element);
    if (!state.following) {
      last = 0;
      // The reader scrolled back to the end: it follows again.
      if (left && foot - top <= threshold) {
        toTop = undefined;
        rest = top;
        set(true);
      } else {
        left ||= foot - top > threshold;
        // A row above that changed size since it was noted is undone first (its resize may not
        // have been reported yet); else the row now first in view is noted.
        if (!hold(element)) {
          note(element);
        }
      }
      return;
    }
    const place = stopOf(element, foot);
    const end = place ?? foot;
    let next = end;
    // Moved by something else (the browser's clamp, the view changing size) or more than a view
    // away: it stands at the end, or a view from it, before this frame is drawn; with reduced
    // motion always at the end.
    const foreign = !asked && Math.abs(top - rest) > 1;
    if (reduced?.matches !== true && !foreign) {
      const from = Math.max(top, end - element.clientHeight);
      const step = glide(
        from,
        end,
        now,
        last === 0 ? FRAME : now - last,
        motion
      );
      next = step.top;
      motion = step.glide;
    } else {
      motion = { end, at: now, speed: 0 };
    }
    if (Math.abs(next - top) >= 0.5) {
      element.scrollTop = next;
    }
    rest = next;
    if (end - next >= 0.5) {
      last = now;
      frame = requestAnimationFrame(tick);
    } else if (place === undefined) {
      last = 0;
      asked = false;
    } else {
      letGo(element, true);
    }
  };

  const soon = () => {
    if (frame === 0 && scroller !== undefined) {
      frame = requestAnimationFrame(tick);
    }
  };

  return {
    get: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    connect: (element) => {
      scroller = element;
      tall = element.scrollHeight;
      // The browser's own anchoring would move it as well: the two together moved it twice as far.
      element.style.setProperty("overflow-anchor", "none");
      const view = element.ownerDocument.defaultView ?? window;
      reduced = view.matchMedia("(prefers-reduced-motion: reduce)");
      // Grown or shrunk: following, the next frame glides to the new end (at once with reduced
      // motion, before this frame is drawn); away from the end, the row in view stays put.
      const sizes = new view.ResizeObserver(() => {
        changed = performance.now();
        tall = element.scrollHeight;
        if (!state.following) {
          left ||= endOf(element) - element.scrollTop > threshold;
          if (!hold(element)) {
            note(element);
          }
        } else if (reduced?.matches === true) {
          const place = stopOf(element, endOf(element));
          if (place === undefined) {
            atEnd(element);
          } else {
            element.scrollTop = place;
            letGo(element, true);
          }
        } else {
          soon();
        }
      });
      const watch = () => {
        sizes.disconnect();
        sizes.observe(element);
        for (const child of element.children) {
          sizes.observe(child);
        }
      };
      watch();
      const children = new view.MutationObserver(watch);
      children.observe(element, { childList: true });
      const parts = new view.MutationObserver(() => {
        redrawn = performance.now();
      });
      parts.observe(element, { childList: true, subtree: true });
      // A scroll: away from the end, the reader's place is noted; following, the next frame goes
      // back to the end while the log is changing, and once it has settled, a scroll that lands
      // away from the end came from elsewhere and lets go. Not one that comes with a change of size,
      // told only after it: a part that took another's place left the log short for a moment, and
      // the browser moved it up.
      const scrolled = () => {
        // A step on the way to the very top; there, moved down by anything else, or too long after
        // the last one, it is over.
        if (toTop !== undefined) {
          const top = element.scrollTop;
          const at = performance.now();
          toTop =
            top > 0 && top <= toTop.from && at - toTop.at < ON_THE_WAY
              ? { from: top, at }
              : undefined;
        }
        // Reading back, a scroll that is not the follower's own hold (the reader's, a page's own
        // jump to a row, the browser's) puts the reader on another row: noted now, before a size
        // change has the row noted before held again, which undid a jump to a row above it.
        if (
          !state.following &&
          (held === undefined || Math.abs(element.scrollTop - held) >= 1)
        ) {
          // At the head of what came last, a part that took another's place left the log short for a
          // moment and the browser moved it up: back to the head, never pulling a downward scroll back.
          const place =
            atHead && performance.now() - redrawn <= REDRAWN
              ? readFrom?.(element)
              : undefined;
          if (place !== undefined && element.scrollTop < place) {
            element.scrollTop = place;
          }
          atHead &&= standsAtHead(element);
          pin(element);
        }
        if (
          state.following &&
          frame === 0 &&
          element.scrollHeight === tall &&
          performance.now() - changed > SETTLE
        ) {
          if (endOf(element) - element.scrollTop > threshold) {
            letGo(element);
            left = true;
          }
          return;
        }
        soon();
      };
      const canScroll = () =>
        state.following && element.scrollHeight > element.clientHeight;
      const wheel = (event: WheelEvent) => {
        toTop = undefined;
        atHead = false;
        if (
          event.deltaY < 0 &&
          canScroll() &&
          !innerScrollsUp(event.target, element)
        ) {
          letGo(element);
        }
      };
      // A finger moving down the screen, more than across it, scrolls back up.
      let touch: { x: number; y: number } | undefined;
      const touchStart = (event: TouchEvent) => {
        toTop = undefined;
        const [first] = event.touches;
        touch = first && { x: first.clientX, y: first.clientY };
      };
      const touchMove = (event: TouchEvent) => {
        atHead = false;
        const [first] = event.touches;
        if (first === undefined || touch === undefined || !canScroll()) {
          return;
        }
        const down = first.clientY - touch.y;
        if (
          event.touches.length === 1 &&
          down > 4 &&
          down > Math.abs(first.clientX - touch.x) &&
          !innerScrollsUp(event.target, element)
        ) {
          letGo(element);
        }
      };
      const key = (event: KeyboardEvent) => {
        if (isControl(event.target)) {
          return;
        }
        const up =
          UP_KEYS.has(event.key) ||
          (event.key === " " && event.shiftKey && event.target === element);
        const down =
          DOWN_KEYS.has(event.key) ||
          (event.key === " " && !event.shiftKey && event.target === element);
        if (up || down) {
          atHead = false;
          toTop =
            (event.key === "Home" ||
              (event.key === "ArrowUp" && event.metaKey)) &&
            element.scrollTop > 0
              ? { from: element.scrollTop, at: performance.now() }
              : undefined;
        }
        if (up && canScroll()) {
          letGo(element);
        }
      };
      // Focus moving to something out of view in the log (Tab, a screen reader's cursor) is the
      // person going there: read before the browser scrolls it into view.
      const focused = (event: FocusEvent) => {
        const { target } = event;
        if (
          !state.following ||
          target === element ||
          !(target instanceof Element)
        ) {
          return;
        }
        const box = element.getBoundingClientRect();
        const rect = target.getBoundingClientRect();
        if (rect.bottom <= box.top || rect.top >= box.bottom) {
          letGo(element);
        }
      };
      element.addEventListener("scroll", scrolled, { passive: true });
      element.addEventListener("focusin", focused);
      element.addEventListener("wheel", wheel, { passive: true });
      element.addEventListener("touchstart", touchStart, { passive: true });
      element.addEventListener("touchmove", touchMove, { passive: true });
      element.addEventListener("keydown", key);
      if (state.following) {
        atEnd(element);
      } else {
        pin(element);
      }
      return () => {
        sizes.disconnect();
        children.disconnect();
        parts.disconnect();
        element.removeEventListener("scroll", scrolled);
        element.removeEventListener("wheel", wheel);
        element.removeEventListener("touchstart", touchStart);
        element.removeEventListener("touchmove", touchMove);
        element.removeEventListener("keydown", key);
        element.removeEventListener("focusin", focused);
        if (scroller === element) {
          stop();
          scroller = undefined;
          pinned = undefined;
          atHead = false;
          toTop = undefined;
          redrawn = Number.NEGATIVE_INFINITY;
        }
      };
    },
    scrollToBottom: ({ behavior = "auto" } = {}) => {
      atHead = false;
      toTop = undefined;
      const was = state.following;
      set(true);
      const element = scroller;
      if (element === undefined) {
        return;
      }
      if (behavior === "smooth" && reduced?.matches !== true) {
        // A new glide from where it stands, unless one is already under way.
        if (!was || frame === 0) {
          asked = true;
          rest = element.scrollTop;
        }
        soon();
      } else {
        stop();
        atEnd(element);
      }
    },
    release: () => {
      stop();
      toTop = undefined;
      left =
        scroller !== undefined &&
        endOf(scroller) - scroller.scrollTop > threshold;
      set(false);
      if (scroller !== undefined) {
        atHead = standsAtHead(scroller);
        pin(scroller);
      }
    },
  };
};
