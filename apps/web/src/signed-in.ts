import type { Identity } from "@grasp-os/shared/rpc";

// What this browser knows of who is signed in, for the first paint of the
// next page it opens: until when someone is signed in here as a member,
// who sees the product's frame. src/theme.js reads it before the app runs,
// and paints the frame, or the sign-in page's night, until the app knows
// (styles.css's shell). Only a guess at a paint: who is signed in is
// core's to say, as the page's connection opens.

/** Where it is kept: a time, in milliseconds since 1970. */
const key = "grasp-signed-in";

/** How long the way to the identity provider and back may take. */
const signingInMs = 10 * 60 * 1000;

const write = (until?: number): void => {
  try {
    if (until === undefined) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, String(until));
    }
  } catch {
    // Storage blocked: the page paints as for someone not signed in.
  }
};

/**
 * Keeps whom core said the page is for: a member until their session
 * ends; a guest, who sees no frame, or nobody, as not signed in.
 */
export const keepSignedIn = (person?: Identity): void => {
  write(
    person === undefined || person.guest === true
      ? undefined
      : Date.parse(person.expiresAt)
  );
};

/** The person leaves to sign in, and comes back signed in, most likely. */
export const expectSignedIn = (): void => {
  write(Date.now() + signingInMs);
};

/** The session ended: whoever opens the next page signs in first. */
export const forgetSignedIn = (): void => {
  write();
};
