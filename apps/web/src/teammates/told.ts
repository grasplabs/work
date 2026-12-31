import type { Starter } from "@grasp-os/shared/teammates";
import type { Look } from "@grasp-os/souls/design";

import type { Said } from "../chat/made-talk.tsx";
import { lookFrom } from "./look.ts";

/** Something said; `waits`, so long after the one before it, in ms. */
export type Line = Said & { waits?: number };

/** What a new Soul was told so far (creator.tsx). */
export interface Told {
  /** Name and job, in that order. */
  answers: readonly string[];
  /** All that was said, but for what was said to them last: that follows from the rest. */
  talk: readonly Line[];
  /** What to say back. Only the person's job and explicit wishes go into the playbook. */
  heard?:
    | { missed: string; unavailable: boolean }
    | { reply: string }
    | "changed"
    | "nonsense"
    | "ready"
    | "renamed"
    | "rude again"
    | "rude"
    | "sentence"
    | "wished"
    | undefined;
  /** What they still want different, once all of that is known. */
  wishes?: readonly string[];
  /** The job of one that was ready made, and what it says of itself; none where somebody said it in their own words. */
  ready?: {
    role: string;
    starter: Starter;
    about: string;
    first: string;
    way: string;
    asks: string;
  };
  /** They pressed to have it: core is making it, or didn't say that it did. Nothing of it changes from then on, as core may have it by its key. */
  asked?: "fails" | "waits";
  /** Core makes it once by this, however often it is asked. */
  key: string;
  /** Its look, where that isn't made from its key. */
  look?: Look;
}
export const canAdd = (told: Told): boolean => told.answers[1] !== undefined;

/** What it looks like, or will. */
export const lookOf = ({ key, look }: Told): Look => look ?? lookFrom(key);

/** Where the new Soul of `owner` is kept as it is made. */
export const newPlace = (owner: string): string => `new ${owner}`;

/** Where the ready-made Soul `id` is kept once somebody said something to it. */
export const readyPlace = (owner: string, id: string): string =>
  `ready ${owner} ${id}`;

/** Where what they were still writing to the one at `place` is kept. */
export const unsaidAt = (place: string): string => `${place} unsaid`;
