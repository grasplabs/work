import type { Starter } from "@grasp-os/shared/teammates";
import type { Look } from "@grasp-os/souls/design";

import { lookFrom } from "./look.ts";

/** What a new Soul was told so far (creator.tsx). */
export interface Told {
  /** Its name, what it does, how that is done, and when it asks: as far as they are known. */
  answers: readonly string[];
  /** What fitted the answers before it, by how many those were: what was asked, and what they might say to it. */
  fitting?: Readonly<
    Record<number, { question: string; offers: readonly string[] }>
  >;
  /** What they still want different, once all of that is known. */
  wishes?: readonly string[];
  /** The job of one that was ready made, and what it says of itself; none where somebody said it in their own words. */
  ready?: { role: string; starter: Starter; about: string; first: string };
  /** They pressed to have it: core is making it, or didn't say that it did. Nothing of it changes from then on, as core may have it by its key. */
  asked?: "fails" | "waits";
  /** Core makes it once by this, however often it is asked. */
  key: string;
  /** Its look, where that isn't made from its key. */
  look?: Look;
}
/** So many things are asked. */
export const ALL = 4;

/** What it looks like, or will. */
export const lookOf = ({ key, look }: Told): Look => look ?? lookFrom(key);

/** Where the new Soul of `owner` is kept as it is made. */
export const newPlace = (owner: string): string => `new ${owner}`;

/** Where the ready-made Soul `id` is kept once somebody said something to it. */
export const readyPlace = (owner: string, id: string): string =>
  `ready ${owner} ${id}`;

/** Where what they were still writing to the one at `place` is kept. */
export const unsaidAt = (place: string): string => `${place} unsaid`;
