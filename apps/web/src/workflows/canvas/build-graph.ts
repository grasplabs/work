import { AXIS_X, CARD_H, CARD_W, TOP_Y, layoutOf } from "./build-layout.ts";
import { failing, triggerOffers } from "./build-model.ts";
import type { BuildNode, Drawing, Fails, WaitKind } from "./build-model.ts";
import type { Side } from "./connectors.tsx";

// The build canvas as a free board (concept/workflow-canvas only): cards stand
// where a person lets them go, and lines join any side of one card to any
// side of another. Nothing joins by itself. The workflow is read from the
// lines alone (`treeOf`): from the trigger, each card's way out to the next,
// an If's Yes and No, a For each's items and what comes after, and a step's
// "when it fails". What the format can't say is drawn and named: a card no
// line from the trigger reaches, a card two lines lead into, and a line
// back to a card the run has already met. "Tidy up" lays the board out as
// the format reads it (`tidy`).

/** A way out of a card: on to the next, an If's two, a For each's items, when it fails. */
export type Out = "next" | "yes" | "no" | "each" | "fail";

/** A card on the board: its step, its centre on x and its top. The trigger is the card "trigger". */
export interface BoardCard {
  id: string;
  offer: string;
  x: number;
  y: number;
  wait?: WaitKind;
  fails?: Fails;
}

/** A line: from a card's way out, on one of its sides, into another card, on one of its sides. */
export interface Link {
  id: string;
  from: string;
  out: Out;
  fromSide: Side;
  to: string;
  toSide: Side;
}

export interface Board {
  cards: BoardCard[];
  links: Link[];
  /** The next number for a new ID. */
  next: number;
}

/** Why a card is not in the workflow as drawn. */
export type Flaw = "loose" | "merge" | "loop";

export const TRIGGER = "trigger";

/** A fresh board: a trigger by hand, nothing else. */
export const freshBoard = (): Board => ({
  cards: [{ id: TRIGGER, offer: "hand", x: AXIS_X, y: TOP_Y }],
  links: [],
  next: 1,
});

/** The steps with ways out of their own: an If's two, a For each's items and what comes after. */
const ownOuts: Partial<Record<string, Out[]>> = {
  if: ["yes", "no"],
  each: ["each", "next"],
};

/** The ways out of a card, in the order a new line takes them. */
export const outsOf = (card: BoardCard): Out[] => {
  if (card.offer === "end") {
    return [];
  }
  const own = ownOuts[card.offer] ?? ["next"];
  return card.fails === "other" && failing.has(card.offer)
    ? [...own, "fail"]
    : own;
};

/** The line leaving `card` by `out`, if one does. */
export const linkOut = (board: Board, card: string, out: Out) =>
  board.links.find((link) => link.from === card && link.out === out);

/** The first way out of `card` no line leaves by yet, or its first when all are taken. */
export const freeOut = (board: Board, card: BoardCard): Out | null => {
  const outs = outsOf(card);
  return (
    outs.find((out) => linkOut(board, card.id, out) === undefined) ??
    outs[0] ??
    null
  );
};

/** A card with `id`. */
export const cardOf = (board: Board, id: string) =>
  board.cards.find((card) => card.id === id);

/** A new card of `offer` at `[x, y]` (its centre and top). */
export const addCard = (
  board: Board,
  offer: string,
  x: number,
  y: number
): [Board, BoardCard] => {
  const card: BoardCard = {
    id: `${offer}-${String(board.next)}`,
    offer,
    x,
    y,
  };
  return [
    { ...board, cards: [...board.cards, card], next: board.next + 1 },
    card,
  ];
};

/** The board with the trigger changed to `offer`. */
export const setTrigger = (board: Board, offer: string): Board => ({
  ...board,
  cards: board.cards.map((card) =>
    card.id === TRIGGER ? { ...card, offer } : card
  ),
});

/** The board with card `id` changed by `change`. */
export const changeCard = (
  board: Board,
  id: string,
  change: (card: BoardCard) => BoardCard
): Board => ({
  ...board,
  cards: board.cards.map((card) => (card.id === id ? change(card) : card)),
});

/** What card `id` does when it fails: a line it no longer has a way for goes. */
export const setFails = (
  board: Board,
  id: string,
  fails: Fails | undefined
): Board => {
  const changed = changeCard(board, id, (card) => {
    const { fails: _was, ...rest } = card;
    return fails === undefined ? rest : { ...rest, fails };
  });
  return fails === "other"
    ? changed
    : {
        ...changed,
        links: changed.links.filter(
          (link) => !(link.from === id && link.out === "fail")
        ),
      };
};

/** Card `id` moved to `[x, y]`. */
export const moveCard = (
  board: Board,
  id: string,
  x: number,
  y: number
): Board => changeCard(board, id, (card) => ({ ...card, x, y }));

/** Card `id` and its lines gone. The trigger stays. */
export const removeCard = (board: Board, id: string): Board =>
  id === TRIGGER
    ? board
    : {
        ...board,
        cards: board.cards.filter((card) => card.id !== id),
        links: board.links.filter((link) => link.from !== id && link.to !== id),
      };

/** Line `id` gone. */
export const removeLink = (board: Board, id: string): Board => ({
  ...board,
  links: board.links.filter((link) => link.id !== id),
});

/** A line from `from`'s way `out` into `to`; the line that left by that way before is replaced. */
export const join = (
  board: Board,
  from: string,
  out: Out,
  fromSide: Side,
  to: string,
  toSide: Side
): Board => {
  if (from === to || to === TRIGGER) {
    return board;
  }
  return {
    ...board,
    links: [
      ...board.links.filter(
        (link) => !(link.from === from && link.out === out)
      ),
      { id: `link-${String(board.next)}`, from, out, fromSide, to, toSide },
    ],
    next: board.next + 1,
  };
};

/** An If's line turned to its other way: Yes to No, and the other line, if any, the other way round. */
export const swapWay = (board: Board, id: string): Board => {
  const link = board.links.find((each) => each.id === id);
  const other: Record<string, Out> = { yes: "no", no: "yes" };
  const to = link === undefined ? undefined : other[link.out];
  if (link === undefined || to === undefined) {
    return board;
  }
  return {
    ...board,
    links: board.links.map((each) => {
      if (each.id === id) {
        return { ...each, out: to };
      }
      return each.from === link.from && each.out === to
        ? { ...each, out: link.out }
        : each;
    }),
  };
};

/**
 * Where each If's lanes meet again: the card that the end of its Yes lane and the end of its No
 * lane both lead into, and nothing else does. The format runs it after the If, whichever lane ran.
 */
const rejoinsOf = (
  board: Board,
  into: Map<string, number>
): Map<string, string> => {
  const target = (from: string, out: Out) => linkOut(board, from, out)?.to;
  const rejoins = new Map<string, string>();
  // The two lean on each other: a lane's end lies past the nested Ifs it meets.
  const find = {
    /** The card with more than one line in that the steps from `start` run into, if they do. */
    endOf: (
      start: string | undefined,
      seen: Set<string>
    ): string | undefined => {
      let at = start;
      let through = false;
      while (at !== undefined && !seen.has(at)) {
        if (!through && (into.get(at) ?? 0) > 1) {
          return at;
        }
        seen.add(at);
        const card = cardOf(board, at);
        if (card?.offer === "if") {
          // A nested If's lanes meet again first; the lane runs on from there.
          at = find.rejoinOf(card, seen);
          through = true;
        } else {
          at = card === undefined ? undefined : target(at, "next");
          through = false;
        }
      }
      return undefined;
    },
    rejoinOf: (card: BoardCard, seen: Set<string>): string | undefined => {
      const known = rejoins.get(card.id);
      if (known !== undefined) {
        return known;
      }
      const yes = find.endOf(target(card.id, "yes"), new Set(seen));
      const no = find.endOf(target(card.id, "no"), new Set(seen));
      if (yes === undefined || yes !== no || into.get(yes) !== 2) {
        return undefined;
      }
      rejoins.set(card.id, yes);
      return yes;
    },
  };
  for (const card of board.cards) {
    if (card.offer === "if") {
      find.rejoinOf(card, new Set([card.id]));
    }
  }
  return rejoins;
};

/** The board read as the format reads it: a tree of steps from the trigger, the rest loose, and what is wrong. */
export const treeOf = (
  board: Board
): { drawing: Drawing; flaws: Map<string, Flaw> } => {
  const flaws = new Map<string, Flaw>();
  const into = new Map<string, number>();
  for (const link of board.links) {
    into.set(link.to, (into.get(link.to) ?? 0) + 1);
  }
  const met = new Set<string>();
  const target = (from: string, out: Out) => linkOut(board, from, out)?.to;
  const rejoins = rejoinsOf(board, into);
  const after = new Set(rejoins.values());
  for (const [id, count] of into) {
    if (count > 1 && !after.has(id)) {
      flaws.set(id, "merge");
    }
  }
  /** The steps from `start` on, following each card's way on to the next. */
  const listFrom = (
    start: string | undefined,
    path: Set<string>
  ): BuildNode[] => {
    const steps: BuildNode[] = [];
    const here = new Set(path);
    let at = start;
    // The card both an If's lanes lead into is met after the If, not at the end of a lane.
    let passing: string | undefined;
    while (at !== undefined) {
      const card = cardOf(board, at);
      if (card === undefined || (after.has(at) && at !== passing)) {
        break;
      }
      if (here.has(at)) {
        flaws.set(at, "loop");
        break;
      }
      if (met.has(at)) {
        // Met already by another way in: two lines lead here, said by its flaw.
        break;
      }
      met.add(at);
      here.add(at);
      const node: BuildNode = {
        id: card.id,
        offer: card.offer,
        ...(card.wait === undefined ? {} : { wait: card.wait }),
        ...(card.fails === undefined ? {} : { fails: card.fails }),
      };
      if (card.offer === "if") {
        node.lanes = [
          listFrom(target(at, "yes"), here),
          listFrom(target(at, "no"), here),
        ];
      }
      if (card.offer === "each") {
        node.lanes = [listFrom(target(at, "each"), here)];
      }
      if (card.fails === "other" && failing.has(card.offer)) {
        node.fail = listFrom(target(at, "fail"), here);
      }
      steps.push(node);
      passing = card.offer === "if" ? rejoins.get(at) : undefined;
      at = card.offer === "if" ? passing : target(at, "next");
    }
    return steps;
  };
  const trigger = cardOf(board, TRIGGER);
  met.add(TRIGGER);
  const steps = listFrom(target(TRIGGER, "next"), new Set([TRIGGER]));
  // What the trigger doesn't reach: chains from each card no line leads to, then any left.
  const loose: Drawing["loose"] = [];
  const rest = () =>
    board.cards.filter((card) => card.id !== TRIGGER && !met.has(card.id));
  const heads = [...rest().filter((card) => !into.has(card.id)), ...rest()];
  for (const head of heads) {
    if (met.has(head.id)) {
      continue;
    }
    flaws.set(head.id, flaws.get(head.id) ?? "loose");
    loose.push({
      id: head.id,
      x: head.x,
      y: head.y,
      steps: listFrom(head.id, new Set()),
    });
  }
  return {
    drawing: {
      trigger: trigger?.offer ?? "hand",
      steps,
      loose,
      next: board.next,
    },
    flaws,
  };
};

/** The side of `to` facing `from`, by where they stand. */
export const facing = (from: BoardCard, to: BoardCard): Side => {
  const dx = to.x - from.x;
  const dy = to.y + CARD_H / 2 - (from.y + CARD_H / 2);
  if (Math.abs(dy) * (CARD_W / CARD_H) >= Math.abs(dx)) {
    return dy >= 0 ? "top" : "bottom";
  }
  return dx >= 0 ? "left" : "right";
};

const opposite: Record<Side, Side> = {
  top: "bottom",
  bottom: "top",
  left: "right",
  right: "left",
};

/** The board laid out as the format reads it: the flow down its column, lanes side by side, loose chains beside. */
export const tidy = (board: Board): Board => {
  const { drawing } = treeOf(board);
  const layout = layoutOf(drawing);
  const placed = new Map(layout.cards.map((card) => [card.id, card]));
  const cards = board.cards.map((card) => {
    const at = placed.get(card.id);
    return at === undefined ? card : { ...card, x: at.x, y: at.y };
  });
  const byId = new Map(cards.map((card) => [card.id, card]));
  const links = board.links.map((link) => {
    const from = byId.get(link.from);
    const to = byId.get(link.to);
    if (from === undefined || to === undefined) {
      return link;
    }
    if (link.out === "fail") {
      return { ...link, fromSide: "right" as const, toSide: "top" as const };
    }
    const toSide = facing(from, to);
    return { ...link, fromSide: opposite[toSide], toSide };
  });
  return { ...board, cards, links };
};

/** Where a list ends that a pressed step joins: the last card down the trigger's way, and its free way on. */
export const tailOf = (board: Board): { card: BoardCard; out: Out } | null => {
  let card = cardOf(board, TRIGGER);
  const seen = new Set<string>();
  while (card !== undefined && !seen.has(card.id)) {
    seen.add(card.id);
    const nextOut: Out | undefined =
      card.offer === "each" ? "next" : outsOf(card)[0];
    if (nextOut === undefined || card.offer === "if") {
      return null;
    }
    const link = linkOut(board, card.id, nextOut);
    if (link === undefined) {
      return { card, out: nextOut };
    }
    card = cardOf(board, link.to);
  }
  return null;
};

// Between the flow's last card and the slot under it.
const SLOT_GAP = 56;

/** The "Add a step" slot under the end of the flow: its middle and top, if the flow has a free way on. */
export const slotOf = (board: Board): { x: number; y: number } | null => {
  const tail = tailOf(board);
  return tail === null
    ? null
    : { x: tail.card.x, y: tail.card.y + CARD_H + SLOT_GAP };
};

/** Whether `[x, y]` on the board is over the slot's block. */
export const overSlot = (board: Board, x: number, y: number): boolean => {
  const slot = slotOf(board);
  return (
    slot !== null &&
    Math.abs(x - slot.x) <= CARD_W / 2 &&
    y >= slot.y &&
    y <= slot.y + CARD_H
  );
};

/** Card `id` seated in the slot: in its place and joined on from the end of the flow. */
export const seat = (board: Board, id: string): Board => {
  const tail = tailOf(board);
  const slot = slotOf(board);
  if (tail === null || slot === null || tail.card.id === id) {
    return board;
  }
  const moved = moveCard(board, id, slot.x, slot.y);
  return join(moved, tail.card.id, tail.out, "bottom", id, "top");
};

/** Whether `value` is an object with a string at each of `keys`. */
const hasStrings = (value: unknown, keys: string[]): boolean =>
  typeof value === "object" &&
  value !== null &&
  keys.every((key) => typeof Reflect.get(value, key) === "string");

/** Whether `value` is a card as this page keeps it. */
const isCard = (value: unknown): value is BoardCard =>
  hasStrings(value, ["id", "offer"]) &&
  typeof value === "object" &&
  value !== null &&
  "x" in value &&
  typeof value.x === "number" &&
  "y" in value &&
  typeof value.y === "number";

/** Whether `value` is a line as this page keeps it. */
const isLink = (value: unknown): value is Link =>
  hasStrings(value, ["id", "from", "out", "fromSide", "to", "toSide"]);

/** Whether `value` is a board as this page keeps it. */
export const isBoard = (value: unknown): value is Board =>
  typeof value === "object" &&
  value !== null &&
  "next" in value &&
  typeof value.next === "number" &&
  "cards" in value &&
  Array.isArray(value.cards) &&
  value.cards.every(isCard) &&
  value.cards.some(
    (card: BoardCard) => card.id === TRIGGER && triggerOffers.has(card.offer)
  ) &&
  "links" in value &&
  Array.isArray(value.links) &&
  value.links.every(isLink);
