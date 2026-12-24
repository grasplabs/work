/**
 * Client onboarding as the admin's model reads it: the
 * threshold Grasp opens at, and how long the listening weeks last.
 */

/** Grasp opens at this share of what it needs, unless the client sets another. */
export const DEFAULT_THRESHOLD = 80;

/** One team in the directory, as the sign-in reads it: a name and a head count, never names. */
export interface DirectoryTeam {
  id: string;
  name: string;
  people: number;
  /** The lead's first name, for the one line that suggests a word from them. */
  lead?: string;
}

/** The two weeks the listening weeks were first drawn for: the quiet window scales from them. An organization's own interviews run as long as its plan (`listenDays`). */
export const LISTEN_DAYS = 14;
