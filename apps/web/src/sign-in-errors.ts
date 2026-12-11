import type { SignInErrorCode } from "@grasp-os/shared/sign-in";
import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

/**
 * What a refused sign-in says, by the code core sends back in `?error=`.
 * Anyone can put anything in that parameter of a link, so the page shows
 * only these fixed messages and never the value itself.
 */
const messages: Readonly<Record<SignInErrorCode, MessageDescriptor>> = {
  provider_unknown: msg`That way of signing in isn't set up here.`,
  method_not_allowed: msg`Sign in with your company's account.`,
  tenant_mismatch: msg`This account isn't part of your company. Sign in with your work account.`,
  guest_not_allowed: msg`Guest accounts can't sign in here. Sign in with your work account.`,
  domain_not_allowed: msg`This account's email address isn't one of your company's. Sign in with your work account.`,
  email_unverified: msg`That account's email address isn't verified.`,
  // A Microsoft account without a mailbox, mostly: Google always sends one.
  email_missing: msg`This account has no email address, so Grasp can't sign you in with it. Ask your IT admin to add an email address to the account, or sign in with an account that has a mailbox.`,
  staff_access_off: msg`This organization doesn't let Grasp staff sign in right now.`,
  not_open_yet: msg`Grasp isn't open for everyone yet: your company's admins are still setting it up. If you were invited to an interview, open the link you were sent.`,
  opens_soon: msg`Your company has finished setting up Grasp, and it opens for everyone soon. If you were invited to an interview, open the link you were sent.`,
  "account not linked": msg`This email address already belongs to an account that signs in another way. Sign in that way, or ask an admin.`,
  state_mismatch: msg`Sign-in took too long or was started in another browser. Sign in again.`,
  state_not_found: msg`Sign-in took too long or was started in another browser. Sign in again.`,
  "unable to create session": msg`You don't have access to Grasp at this company. Ask an admin.`,
  // Someone removed or suspended: told as anyone else without access.
  BANNED_USER: msg`You don't have access to Grasp at this company. Ask an admin.`,
  access_denied: msg`Sign-in was cancelled or turned down. Sign in again, or ask an admin if it keeps happening.`,
  consent_required: msg`Your company's sign-in needs your consent first. Sign in again and accept the request.`,
  login_required: msg`Your company's sign-in asked you to sign in first. Sign in again.`,
  temporarily_unavailable: msg`Your company's sign-in is unavailable right now. Try again in a few minutes.`,
  invalid_state: msg`Sign-in took too long or was started in another browser. Sign in again.`,
  // Better Auth sends these for a provider it can't use and for one-off
  // failures alike (a token or discovery request that failed once).
  invalid_provider: msg`Grasp couldn't finish signing you in with your company's account. Sign in again, and contact Grasp support if it keeps happening.`,
  discovery_failed: msg`Grasp couldn't finish signing you in with your company's account. Sign in again, and contact Grasp support if it keeps happening.`,
};

const fallback = msg`Grasp couldn't sign you in. Try again, or ask an admin.`;

const isKnownCode = (code: string): code is SignInErrorCode =>
  Object.hasOwn(messages, code);

/** The message for a sign-in refused with `code`. */
export const signInErrorMessage = (code: string): string =>
  i18n._(isKnownCode(code) ? messages[code] : fallback);

/**
 * The `error=<code>` a refused sign-in comes back with, picked from a
 * route's search parameters (for `validateSearch`).
 */
export const signInErrorSearch = (
  search: Record<string, unknown>
): { error?: string } =>
  typeof search.error === "string" ? { error: search.error } : {};

/**
 * The page to come back to after signing in, for the sign-in page's
 * `returnTo`: its path and search (a setup step, a deep link's input),
 * less `error`, which a refused sign-in adds and the sign-in page shows
 * itself, and any `error_description`, which it never shows. The search
 * as the address writes it, encoded, so it holds no space or control
 * character the sign-in page refuses.
 */
export const returnPathOf = (pathname: string, searchStr: string): string => {
  const search = new URLSearchParams(searchStr);
  search.delete("error");
  search.delete("error_description");
  const rest = search.toString();
  return rest === "" ? pathname : `${pathname}?${rest}`;
};
