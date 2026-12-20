import {
  appProviderSchema,
  clientConnectorIdSchema,
  urlConnectorIdSchema,
} from "@grasp-os/shared/connect";
import { permissionActionSchema } from "@grasp-os/shared/permissions";
import { z } from "zod";

import { skillFrontmatterOf } from "./skills.ts";

// What a skill needs to be of use (GRA-1844), as its `SKILL.md` declares
// it in its frontmatter, by the names the platform already gives a
// caller's connections and tools:
//
//   requires:
//     connections: [microsoft]   # a native provider, or a connector's ID
//     tools: [users.sendMail] # a connection's action: its tool's name
//
// A skill whose needs the caller lacks is never listed, selected or read
// for them (brain/skill-selection.ts): it is as if it weren't there. A need is
// never a grant: nothing about a skill is checked when a call is made.
// Checked when a skill is written (brain/index.ts), so a malformed
// declaration is refused there, never read as "needs nothing".

/**
 * A connection's provider, as connect names it: a native one or a
 * built-in's name, a connector made from a URL's ID, or a client
 * connector's.
 */
export const skillProviderSchema = z.union([
  appProviderSchema,
  urlConnectorIdSchema,
  clientConnectorIdSchema,
]);

const needsSchema = z
  .strictObject({
    connections: z.array(skillProviderSchema).min(1).optional(),
    tools: z.array(permissionActionSchema).min(1).optional(),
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

/** Whether `needs` declares anything at all. */
export const needsAnything = (needs: SkillNeeds): boolean =>
  needs.connections.length > 0 || needs.tools.length > 0;

/** A tool must come from a named provider when the skill requires one.
 * A single provider's requirements must fit one account. A skill naming
 * several providers can use tools across those providers alone. */
export const meets = (held: HeldCapabilities, needs: SkillNeeds): boolean => {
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

// What a skill says of itself for Home (home-skills.ts), in its
// frontmatter beside what it needs, by the names connections already give
// their tools:
//
//   home:
//     readTools: [attio.search_records]  # it may look things up with these
//     writeTools: [attio.create_note]    # it may offer these as follow-ups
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
    readTools: z.array(permissionActionSchema).min(1).optional(),
    writeTools: z.array(permissionActionSchema).min(1).optional(),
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
  );

/** What a skill says of itself for Home; nothing of either when it says nothing. */
export interface HomeSkillMeta {
  readTools: readonly string[];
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
