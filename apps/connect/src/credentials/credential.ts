/** What a call's requests carry to sign in, and what of it is secret. */
export interface Credential {
  /** Each header, by its lowercase name. */
  headers: Record<string, string>;
  /**
   * Every text an answer may not hand on (network/egress.ts): the token or key
   * as the vendor issued it, and as a header carries it.
   */
  secrets: string[];
}

/** One token or key, `secret`, sent in `header` after `prefix`. */
export const headerCredential = (
  header: string,
  secret: string,
  prefix = ""
): Credential => ({
  headers: { [header]: `${prefix}${secret}` },
  secrets: [`${prefix}${secret}`, secret],
});

/** An OAuth access token, as a request carries it. */
export const bearer = (accessToken: string): Credential =>
  headerCredential("authorization", accessToken, "Bearer ");
