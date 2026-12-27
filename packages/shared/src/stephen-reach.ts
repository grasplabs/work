import { z } from "zod";

import { identifierSchema } from "./ids.ts";
import { toolClassTeamsMax } from "./tool-classes.ts";
import type { ToolClassAudience } from "./tool-classes.ts";

// Settings › Chat apps: who can reach the company's assistant in its chat
// apps (Teams first), and what each place lets him do. Not the
// onboarding interviewer, who is also called Stephen (`StephenSetup`):
// this is the assistant people chat with. A place only ever narrows what
// is set above it, never widens it. What each tool of a suite or a
// connector may do is chosen on each connection's page (GRA-2383).

const nobody = z.strictObject({ who: z.literal("nobody") });
const everyone = z.strictObject({ who: z.literal("everyone") });
const someTeams = z.strictObject({
  who: z.literal("teams"),
  teams: z.array(identifierSchema).min(1).max(toolClassTeamsMax),
});

/**
 * Who a place lets reach Stephen: as for Stephen as a whole
 * (`asStephen`), or fewer: nobody, or the people in some teams who may
 * reach him at all. `everyone` there is everyone Stephen reaches.
 */
export const placeAudienceSchema = z.discriminatedUnion("who", [
  z.strictObject({ who: z.literal("asStephen") }),
  nobody,
  everyone,
  someTeams,
]);
export type PlaceAudience = z.infer<typeof placeAudienceSchema>;

/**
 * For whom one of the company's agents has a class on (agents.ts): as
 * the company has the class (`asClass`), or fewer: nobody, or the people
 * in some teams it is on for.
 */
export const appClassAudienceSchema = z.discriminatedUnion("who", [
  z.strictObject({ who: z.literal("asClass") }),
  nobody,
  everyone,
  someTeams,
]);
export type AppClassAudience = z.infer<typeof appClassAudienceSchema>;

/**
 * The places Settings › Chat apps always shows, set or not. A place is a
 * chat platform, by its Chat SDK adapter's name (`chatPlatformSchema`).
 */
export const stephenPlaces = ["teams"] as const;

/** One place, as the company has it now. */
export interface StephenPlaceSetting {
  place: string;
  audience: PlaceAudience;
  /** Whether he does things for people here, or only answers. */
  acts: boolean;
  /** The admin who last changed it; `null` while it is the default. */
  changedBy: string | null;
  /** ISO 8601; `null` while it is the default. */
  changedAt: string | null;
}

/** Settings › Chat apps, as the company has it now. */
export interface StephenReach {
  /** Off, he answers nobody in any chat app; Grasp's own chat keeps working. */
  on: boolean;
  /** Who may reach him at all. */
  audience: ToolClassAudience;
  changedBy: string | null;
  changedAt: string | null;
  places: StephenPlaceSetting[];
  /** The company's teams, by name: what an audience may name. */
  teams: { teamId: string; name: string }[];
}

/** What Stephen does for one person in one place, as Settings › Chat apps has it now. */
export interface StephenFor {
  /** Whether he answers them there at all. */
  reaches: boolean;
  /** Whether he does things for them there, or only answers. */
  acts: boolean;
}

/** Settings › Chat apps over `/rpc`, on `connections`: admins only; every change audited. */
export interface StephenReachApi {
  stephenReach: () => Promise<StephenReach>;
  /**
   * Turns him on or off in every chat app, or says who may reach him; what
   * is undefined stays as it is, and one of the two is given.
   */
  setStephenReach: (
    on: boolean | undefined,
    audience: ToolClassAudience | undefined
  ) => Promise<void>;
  /**
   * Narrows who reaches him in one place, or says whether he acts there;
   * what is undefined stays as it is. With neither, adds the place as it
   * comes, and leaves one that was added or changed before as it is.
   */
  setStephenPlace: (
    place: string,
    audience: PlaceAudience | undefined,
    acts: boolean | undefined
  ) => Promise<void>;
}
