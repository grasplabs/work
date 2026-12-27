import { z } from "zod";

import {
  companyToolClassSchema,
  companyToolClasses,
} from "./company-tool-classes.ts";
import type { CompanyToolClass } from "./company-tool-classes.ts";
import type { ToolReach } from "./connector-specs.ts";
import { identifierSchema } from "./ids.ts";

/**
 * The classes a company turns on or off, rather than tool by tool. `never`
 * is the platform's own rule, for what Grasp never does whatever a company
 * turns on: no tool's reach makes one.
 */
export const toolClasses = [
  "read-own",
  "read-company",
  "change-own",
  "change-company",
  "reach-others",
  "read-others",
  "never",
] as const;

export type ToolClass = (typeof toolClasses)[number];

/**
 * A tool's class, from what it declares. Reaching others is its own class
 * whatever the flags say: a read that reaches someone (a read receipt, a
 * meeting's attendees told) still reaches them. Otherwise a read-only tool
 * reads and any other changes something. Whether a change destroys
 * anything doesn't move it to another class: it decides how a held call
 * reads, not whether the class is on. Reading what others said in the
 * person's own chats and meetings is a class of its own, off until a
 * company turns it on: their words are someone else's, even where the
 * person may read them. Writing there reaches the people in them.
 */
export const toolClassOf = ({
  readOnly,
  reach,
}: {
  readOnly: boolean;
  reach: ToolReach;
}): Exclude<ToolClass, "never"> => {
  if (reach === "others") {
    return "reach-others";
  }
  if (reach === "conversations") {
    return readOnly ? "read-others" : "reach-others";
  }
  if (readOnly) {
    return reach === "own" ? "read-own" : "read-company";
  }
  return reach === "own" ? "change-own" : "change-company";
};

/** A mail tool's class in its person's own mailbox (`switchedClassOf`). */
const inOwnMailbox: Readonly<Record<CompanyToolClass, CompanyToolClass>> = {
  "read-own": "read-own",
  "read-company": "read-own",
  "change-own": "change-own",
  "change-company": "change-own",
  "reach-others": "reach-others",
  "read-others": "read-others",
};

/**
 * The input property a release's native mail tool's mailbox is in: its
 * manifest's `resource` for a tool that reads, changes or sends email (its
 * `mail`), null for one that takes no mailbox, undefined for a tool that
 * isn't a mail tool. Only for a release's connectors: a client's new
 * version may not declare `mail`, and one approved before that has no
 * class lowered by it (connect's connectors/client-connectors.ts,
 * calls/tool-choices.ts).
 */
export const mailboxOf = (declared: {
  mail?: unknown;
  resource: string | null;
}): string | null | undefined =>
  declared.mail === undefined ? undefined : declared.resource;

/**
 * The class whose switch decides a release's native tool: its class, but
 * a mail tool's whose resource is its mailbox (`mailbox`, `mailboxOf`)
 * counts as in its person's own mailbox. Core checks a chat's call against
 * it (tool-classes.ts `checkedClassOf`), and connect decides by it whether
 * connecting starts the tool allowed (its calls/tool-choices.ts). The mailbox a call
 * reaches is checked in connect, which knows it: its own, or one the
 * company pointed the agent at.
 */
export const switchedClassOf = (
  toolClass: CompanyToolClass,
  mailbox: string | null | undefined
): CompanyToolClass =>
  typeof mailbox === "string" ? inOwnMailbox[toolClass] : toolClass;

/** Most teams one class may be on for. */
export const toolClassTeamsMax = 20;

/**
 * For whom a class is on: nobody, everyone, or the people in any of some
 * teams. It binds the chat's agent, for the person it acts for, wherever
 * it works (the web chat, a chat app): its calls of a class that is off
 * for that person are refused before core signs them for connect.
 */
export const toolClassAudienceSchema = z.discriminatedUnion("who", [
  z.strictObject({ who: z.literal("nobody") }),
  z.strictObject({ who: z.literal("everyone") }),
  z.strictObject({
    who: z.literal("teams"),
    teams: z.array(identifierSchema).min(1).max(toolClassTeamsMax),
  }),
]);

export type ToolClassAudience = z.infer<typeof toolClassAudienceSchema>;

/**
 * Each class as it is until an admin changes it: reading and changing
 * what is the person's own on for everyone, the rest off.
 */
export const defaultToolClassAudiences: Readonly<
  Record<CompanyToolClass, ToolClassAudience>
> = {
  "read-own": { who: "everyone" },
  "read-company": { who: "nobody" },
  "change-own": { who: "everyone" },
  "change-company": { who: "nobody" },
  "reach-others": { who: "nobody" },
  "read-others": { who: "nobody" },
};

/** The classes an admin just turned on, for `ConnectApi.requireClassRights`. */
export const requireClassRightsSchema = z.strictObject({
  classes: z.array(companyToolClassSchema).max(companyToolClasses.length),
  /**
   * Whether shared mailboxes' rights are needed too: an admin just pointed
   * Stephen at one, or turned a class on while one is pointed at.
   */
  sharedMailbox: z.boolean().optional(),
});

export type RequireClassRights = z.input<typeof requireClassRightsSchema>;

/** One class, as the company has it now. */
export interface ToolClassSetting {
  toolClass: CompanyToolClass;
  audience: ToolClassAudience;
  /** The admin who last changed it; `null` while it is the default. */
  changedBy: string | null;
  /** ISO 8601; `null` while it is the default. */
  changedAt: string | null;
}
