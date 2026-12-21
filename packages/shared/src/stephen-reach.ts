import { z } from "zod";

import { toolClassTeamsMax } from "./connect.ts";
import type { ToolClassAudience } from "./connect.ts";
import { identifierSchema } from "./ids.ts";

// Settings › Stephen: who can reach the company's assistant in its chat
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
 * The places Settings › Stephen always shows, set or not. A place is a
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

/**
 * An app Stephen can act in, a native connector by its provider: what each
 * of its tools may do is chosen on each connection's page (GRA-2383), not
 * here.
 */
export interface StephenAppSetting {
  app: string;
  /** Its name in the catalog, as the Connectors pages show it; its provider where the catalog doesn't list it. */
  name: string;
}

/** Settings › Stephen, as the company has it now. */
export interface StephenReach {
  /** Off, he answers nobody in any chat app; Grasp's own chat keeps working. */
  on: boolean;
  /** Who may reach him at all. */
  audience: ToolClassAudience;
  changedBy: string | null;
  changedAt: string | null;
  places: StephenPlaceSetting[];
  apps: StephenAppSetting[];
  /** The company's teams, by name: what an audience may name. */
  teams: { teamId: string; name: string }[];
}

/** What Stephen does for one person in one place, as the door asks it. */
export interface StephenFor {
  /** Whether he answers them there at all. */
  reaches: boolean;
  /** Whether he does things for them there, or only answers. */
  acts: boolean;
}

/** Settings › Stephen over `/rpc`, on `connections`: admins only; every change audited. */
export interface StephenReachApi {
  stephenReach: () => Promise<StephenReach>;
  /** Turns him on or off in every chat app, and says who may reach him. */
  setStephenReach: (on: boolean, audience: ToolClassAudience) => Promise<void>;
  /** Narrows who reaches him in one place, and whether he acts there. */
  setStephenPlace: (
    place: string,
    audience: PlaceAudience,
    acts: boolean
  ) => Promise<void>;
}
