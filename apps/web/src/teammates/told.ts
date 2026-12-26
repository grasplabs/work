import type { Starter } from "@grasp-os/shared/teammates";
import type { Look } from "@grasp-os/souls/design";

/** What a new Soul was told so far (creator.tsx). */
export interface Told {
  /** Its name, what it does, how that is done, and when it asks: as far as they are known. */
  answers: readonly string[];
  /** What fitted the answers before it, by how many those were: what was asked, and what they might say to it. */
  fitting?: Readonly<
    Record<number, { question: string; offers: readonly string[] }>
  >;
  /** The job of one that was ready made; none where somebody said it in their own words. */
  ready?: { role: string; starter: Starter };
  /** Core makes it once by this, however often it is asked. */
  key: string;
  /** Its look, where that isn't made from its key. */
  look?: Look;
}
/** So many things are asked. */
export const ALL = 4;
