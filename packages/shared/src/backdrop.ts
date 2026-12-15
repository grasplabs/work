import { z } from "zod";

// What stands behind Chat's start: nothing, or one of four quiet grounds
// drawn in the theme's own colours, so each fits light, dark and every
// accent (apps/web/src/chat/backdrop/backdrop.tsx). The choice is the
// person's, kept on their account (`SessionApi.setBackdrop`) as its one
// word, so it follows them to every browser; core and the page take the
// same list from here.

/** Every backdrop, in the order a picker lists them. */
export const backdropKinds = [
  "none",
  "mist",
  "horizon",
  "grid",
  "dither",
] as const;

export type BackdropKind = (typeof backdropKinds)[number];

/** A backdrop as the page sends it to be kept. */
export const backdropSchema = z.enum(backdropKinds);

/** The backdrop until the person chooses one: the page's own clean ground. */
export const defaultBackdrop: BackdropKind = "none";

/** The backdrop a kept word names; the first for none kept, or one Grasp doesn't offer. */
export const backdropOf = (word: string | null): BackdropKind =>
  backdropKinds.find((kind) => kind === word) ?? defaultBackdrop;
