/**
 * The opportunity deck, as an organization's Steps ask for it, behind the
 * Access check every request passes (src/access.ts), as the verified staff
 * member the request comes from (src/clients/opportunity-deck.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";
import { z } from "zod";

import { deckHtml, deckLogos } from "./deck-html.ts";
import { askDeck, deckInputSchema } from "./opportunity-deck.ts";
import type { DeckRefusal } from "./opportunity-deck.ts";

/** Where the deck stands, as the page shows it: never the deck itself, which only the file carries. */
export type DeckState =
  | {
      refused: null;
      making: string | null;
      madeAt: string | null;
      heldBack: { at: string; reasons: string[] } | null;
    }
  | { refused: DeckRefusal };

/** Asks for a new deck, or reads where it stands. */
export const deckFn = createServerFn({ method: "POST" })
  .validator(deckInputSchema)
  .handler(async ({ data, context }): Promise<DeckState> => {
    const answer = await askDeck(env, context.staff, data);
    if (answer.view === null) {
      return { refused: answer.refused };
    }
    return {
      refused: null,
      making: answer.view.making,
      madeAt: answer.view.deck?.at ?? null,
      heldBack: answer.view.heldBack,
    };
  });

/** The deck as one HTML file to save: its name and its page, or why there is none. */
export type DeckFile =
  | { refused: null; name: string; html: string }
  | { refused: DeckRefusal | "no_deck" };

/** A file name from the company's name: letters, digits and dashes. */
const fileNameOf = (company: string, at: string): string => {
  const slug = company
    .normalize("NFKD")
    .replaceAll(/[^\p{L}\p{N}]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .toLowerCase();
  return `${slug === "" ? "company" : slug}-opportunity-map-${at.slice(0, 10)}.html`;
};

/** Reads the deck core keeps and draws it as one HTML file. */
export const deckFileFn = createServerFn({ method: "POST" })
  .validator(z.object({ clientId: deckInputSchema.shape.clientId }))
  .handler(async ({ data, context }): Promise<DeckFile> => {
    const answer = await askDeck(env, context.staff, {
      clientId: data.clientId,
      ask: { kind: "read" },
    });
    if (answer.view === null) {
      return { refused: answer.refused };
    }
    const { deck } = answer.view;
    if (deck === null) {
      return { refused: "no_deck" };
    }
    return {
      refused: null,
      name: fileNameOf(deck.company, deck.at),
      html: deckHtml(deck, await deckLogos(deck)),
    };
  });
