// An interview link's secret, kept in this tab alone while it is away
// signing in (api.ts `linkSecret` takes it back): the company's sign-in
// sends the page back without what follows the `#`. Never in the address
// the sign-in keeps, which core stores until it is back. Forgotten too when
// a session in this tab ends (core-connection.ts): it was the link of
// someone whose session is over.

/** Where this tab keeps a link's secret while it is away signing in. */
const signingInSecret = "grasp.interview.signing-in";
/** The address's query while it is away signing in (`?jump=`, `?readback=`), kept beside the secret. */
const signingInSearch = "grasp.interview.signing-in-search";

/** Keeps `secret`, and the address's query, while this tab is away signing in. */
export const keepWhileSigningIn = (secret: string): void => {
  try {
    sessionStorage.setItem(signingInSecret, secret);
    sessionStorage.setItem(signingInSearch, window.location.search);
  } catch {
    // Storage refused: they open their link again from their email.
  }
};

/** Forgets what this tab kept while away signing in. */
export const forgetKeptWhileSigningIn = (): void => {
  try {
    sessionStorage.removeItem(signingInSecret);
    sessionStorage.removeItem(signingInSearch);
  } catch {
    // Storage refused: nothing was kept.
  }
};

/** What this tab kept while away signing in, if anything, forgotten as it is taken. */
export const takeKeptWhileSigningIn = (): {
  secret: string | null;
  search: string;
} => {
  let secret: string | null = null;
  let search = "";
  try {
    secret = sessionStorage.getItem(signingInSecret);
    search = sessionStorage.getItem(signingInSearch) ?? "";
  } catch {
    // Storage refused: the link's own address is all there is.
  }
  forgetKeptWhileSigningIn();
  return { secret, search };
};
