import { workflowResourceIdSchema } from "@grasp-os/shared/ids";
import { z } from "zod";

import { skillFrontmatterOf } from "./skills.ts";

// A capability is an opaque name, never a grant. Hosts can restrict their
// own namespaces further when they accept a skill.
const capabilitySchema = z
  .string()
  .max(256)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/u);

const needsSchema = z
  .strictObject({
    connections: z.array(capabilitySchema).min(1).optional(),
    tools: z.array(capabilitySchema).min(1).optional(),
  })
  .optional();

/** What a skill needs: connections by provider, tools by name; none of either when it declares none. */
export interface SkillNeeds {
  connections: readonly string[];
  tools: readonly string[];
}

/** Keep each connection's effective tools with its provider. */
export type HeldCapabilities = readonly {
  provider: string;
  tools: ReadonlySet<string>;
}[];

/** Join actions to the account that supplies them for both Home and chat. */
export const heldOn = (
  owners: readonly { id: string; provider: string }[],
  tools: readonly { connectionId: string; action: string }[]
): HeldCapabilities => {
  const byId = Map.groupBy(tools, (tool) => tool.connectionId);
  return owners.map(({ id, provider }) => ({
    provider,
    tools: new Set(byId.get(id)?.map(({ action }) => action)),
  }));
};

export const heldNothing: HeldCapabilities = [];

export const skillNeedsFrom = (value: unknown): SkillNeeds | null => {
  const parsed = needsSchema.safeParse(value);
  if (!parsed.success) {
    return null;
  }
  return {
    connections: parsed.data?.connections ?? [],
    tools: parsed.data?.tools ?? [],
  };
};

/**
 * What the skill `text` declares it needs, or null when it isn't a skill or
 * its declaration isn't the format's (above).
 */
export const skillNeedsOf = (text: string): SkillNeeds | null => {
  const frontmatter = skillFrontmatterOf(text);
  if (frontmatter === null) {
    return null;
  }
  return skillNeedsFrom(frontmatter.requires);
};

// How a skill has today's answer looked up for a reply, in its frontmatter:
//
//   lookup:
//     workflow: 13b89293-8d68-4d35-9b0a-20f9877264f3
//     version: 3
//
// The workflow at the version its admin approved, never a newer one. Like a
// need, it grants nothing (core's teammates/lookup.ts).

const lookupSchema = z
  .strictObject({
    workflow: workflowResourceIdSchema,
    version: z.int().positive(),
  })
  .optional();

/** The workflow a skill looks things up with, at one version. */
export type SkillLookup = NonNullable<z.infer<typeof lookupSchema>>;

/**
 * What the skill `text` looks things up with: undefined when it looks
 * nothing up, null when it isn't a skill or its declaration isn't the
 * format's (above).
 */
export const skillLookupOf = (text: string): SkillLookup | null | undefined => {
  const frontmatter = skillFrontmatterOf(text);
  if (frontmatter === null) {
    return null;
  }
  const parsed = lookupSchema.safeParse(frontmatter.lookup);
  return parsed.success ? parsed.data : null;
};

/** Whether `needs` declares anything at all. */
export const needsAnything = (needs: SkillNeeds): boolean =>
  needs.connections.length > 0 || needs.tools.length > 0;

/** A tool must come from a named provider when the skill requires one.
 * A single provider's requirements must fit one account. A skill naming
 * several providers can use tools across those providers alone. */
export const meetsSkillNeeds = (
  held: HeldCapabilities,
  needs: SkillNeeds
): boolean => {
  const providers = [...new Set(needs.connections)];
  const { tools } = needs;
  if (providers.length === 1) {
    return held.some(
      (each) =>
        each.provider === providers[0] &&
        tools.every((tool) => each.tools.has(tool))
    );
  }
  return (
    providers.every((provider) =>
      held.some((each) => each.provider === provider)
    ) &&
    tools.every((tool) =>
      held.some(
        (each) =>
          (providers.length === 0 || providers.includes(each.provider)) &&
          each.tools.has(tool)
      )
    )
  );
};

// What a skill says of itself for Home (core's home/skills.ts), in its
// frontmatter beside what it needs, by the names connections already give
// their tools:
//
//   home:
//     readTools: [search-records]        # it may look things up with these
//     readInput:                         # what such a lookup always gives,
//       search-records:                  # beside the words it looks for
//         object: companies
//     writeTools: [create-note]          # it may offer these as follow-ups
//     alwaysInclude: true                # a policy every Home prompt holds
//     only: true                         # for Home alone: no chat, App or
//                                        # workflow lists, selects or reads it
//     exclude: true                      # never for Home; chats may use it
//
// Like a need, it grants nothing: each tool is still the caller's own to
// call, checked when it is called. Checked when a skill is written
// (brain/index.ts), so a malformed one is refused there; read here, a
// malformed one is null, and Home leaves that skill out.

const homeMetaSchema = z
  .strictObject({
    readTools: z.array(capabilitySchema).min(1).optional(),
    readInput: z
      .record(
        capabilitySchema,
        z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
      )
      .optional(),
    writeTools: z.array(capabilitySchema).min(1).optional(),
    alwaysInclude: z.boolean().optional(),
    only: z.boolean().optional(),
    exclude: z.boolean().optional(),
  })
  .optional()
  .refine(
    (value) =>
      !(
        value?.exclude === true &&
        (value.only === true ||
          value.alwaysInclude === true ||
          value.readTools !== undefined ||
          value.writeTools !== undefined)
      )
  )
  .refine((value) =>
    Object.keys(value?.readInput ?? {}).every(
      (tool) => value?.readTools?.includes(tool) === true
    )
  );

/** What a skill says of itself for Home; nothing of either when it says nothing. */
export interface HomeSkillMeta {
  readTools: readonly string[];
  /** What a lookup with a tool always gives it, by the tool's name. */
  readInput: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  writeTools: readonly string[];
  alwaysInclude: boolean;
  /** For Home alone (brain/skill-selection.ts leaves it out everywhere else). */
  only: boolean;
  /** Excluded from Home while remaining available to chats. */
  exclude: boolean;
}

export const homeMetaFrom = (value: unknown): HomeSkillMeta | null => {
  const parsed = homeMetaSchema.safeParse(value);
  if (!parsed.success) {
    return null;
  }
  return {
    readTools: parsed.data?.readTools ?? [],
    readInput: parsed.data?.readInput ?? {},
    writeTools: parsed.data?.writeTools ?? [],
    alwaysInclude: parsed.data?.alwaysInclude ?? false,
    only: parsed.data?.only ?? false,
    exclude: parsed.data?.exclude ?? false,
  };
};

/**
 * What the skill `text` says of itself for Home, or null when it isn't a
 * skill or what it says isn't the format's (above).
 */
export const homeSkillMetaOf = (text: string): HomeSkillMeta | null => {
  const frontmatter = skillFrontmatterOf(text);
  if (frontmatter === null) {
    return null;
  }
  return homeMetaFrom(frontmatter.home);
};
