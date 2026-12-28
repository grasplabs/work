import { isAppNamedIn, plainName } from "@grasp-os/shared/app-names";
import type { NamedApp } from "@grasp-os/shared/app-names";
import type { ChatPlan, ChatPlanNeed } from "@grasp-os/shared/chat-plans";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import type { CatalogEntry } from "@grasp-os/shared/connector-catalog";
import { permissionErrors } from "@grasp-os/shared/permissions";

import { sharedFor } from "../../connections/audiences.ts";
import {
  entryKey,
  hiddenEntries,
} from "../../connections/hidden-connectors.ts";
import { memberOf } from "../../connections/person.ts";
import { readsWithoutGrant } from "../../permissions/ungranted-reads.ts";

// Which apps a plan's parts need connected (`proposePlan`). The agent names
// each as the person knows it ("Outlook"); which app that is, and whether
// Grasp's own connector or a server's carries it out, is the catalog's to
// say. So it is found here, once, as the plan is proposed, and kept with the
// call's result: the card and Build it read that, and a name nothing offered
// goes by is refused back to the agent, never shown.

/** How many apps close to a name nothing goes by the refusal gives. */
const closestShown = 3;

/** An app a plan may name. */
interface NameableApp extends NamedApp, Pick<CatalogEntry, "source" | "id"> {}

/** An app a plan names, and what the person knows it by: the product named, else its own name. */
interface NamedNeed {
  app: NameableApp;
  knownAs: string;
}

/**
 * The app `name` is, in the first of `tiers` that has one: there, the one
 * whose ID or own name it is, else the one with a product of that name.
 */
const appNamed = (
  tiers: readonly (readonly NameableApp[])[],
  name: string
): NamedNeed | undefined => {
  const wanted = plainName(name);
  if (wanted === "") {
    return undefined;
  }
  for (const apps of tiers) {
    const own = apps.find(
      (app) => plainName(app.id) === wanted || plainName(app.name) === wanted
    );
    if (own !== undefined) {
      return { app: own, knownAs: own.name };
    }
    for (const app of apps) {
      const product = app.products?.find((each) => plainName(each) === wanted);
      if (product !== undefined) {
        return { app, knownAs: product };
      }
    }
  }
  return undefined;
};

/**
 * The apps a plan may name for `person`, in tiers, those that do its work
 * first: the ones they have connected, then those whose connection needs
 * signing in to again, then all the catalog offers. A connection is theirs
 * as the chat's agent uses one with no grant (`readsWithoutGrant`): their
 * own, or a shared one open to them. An app an admin hid is in no tier, as
 * nobody connects or uses it. A connected app the catalog doesn't list, or
 * lists another for now (`supersededBy`), still is one they have connected.
 */
const nameableApps = async (
  env: Env,
  person: ConnectionPerson
): Promise<NameableApp[][]> => {
  const [catalog, hidden, listed, shared] = await Promise.all([
    env.CONNECT.catalog(),
    hiddenEntries(env),
    env.CONNECT.listConnections(person),
    sharedFor(env, person.userId),
  ]);
  const entryOf = new Map(
    catalog.entries.map((entry) => [entryKey(entry.source, entry.id), entry])
  );
  const connected = (["active", "needs_reauth"] as const).map((status) =>
    listed
      .filter(
        (connection) =>
          connection.status === status &&
          !hidden.has(entryKey(connection.source, connection.provider)) &&
          readsWithoutGrant(connection, person.userId, shared)
      )
      .map(
        ({ source, provider, name }): NameableApp =>
          entryOf.get(entryKey(source, provider)) ?? {
            source,
            id: provider,
            name,
          }
      )
  );
  return [
    ...connected,
    catalog.entries.filter(
      ({ source, id, supersededBy }) =>
        supersededBy === undefined && !hidden.has(entryKey(source, id))
    ),
  ];
};

/** Why `name` is refused, with the apps closest to it: one whose name stands in it, or it in theirs. */
const refusalOf = (apps: readonly NameableApp[], name: string): string => {
  const closest = new Set(
    apps
      .filter(
        (app) =>
          isAppNamedIn(app, name) ||
          [app.name, ...(app.products ?? [])].some((each) =>
            isAppNamedIn({ name }, each)
          )
      )
      .map((app) => app.name)
  );
  const hint =
    closest.size === 0
      ? ""
      : ` Closest: ${[...closest].slice(0, closestShown).join(", ")}.`;
  return `${JSON.stringify(name)} is no app the person has connected or can connect.${hint}`;
};

/**
 * The apps the parts of `plan` need connected, each once with the parts
 * that need it, as the person `personId` has or can connect them. Refused
 * back to the agent when a name is none of them, saying which come close.
 */
export const planNeedsOf = async (
  env: Env,
  personId: string,
  plan: ChatPlan
): Promise<ChatPlanNeed[]> => {
  const member = await memberOf(env, personId);
  if (member === null) {
    throw permissionErrors.create("permission.person_inactive");
  }
  const tiers = await nameableApps(env, member.person);
  const found = new Map<string, ChatPlanNeed>();
  const refused = new Set<string>();
  for (const { kind, needs = [] } of plan.parts) {
    for (const name of needs) {
      const named = appNamed(tiers, name);
      if (named === undefined) {
        refused.add(refusalOf(tiers.flat(), name));
        continue;
      }
      const { app, knownAs } = named;
      const key = entryKey(app.source, app.id);
      const need = found.get(key);
      found.set(key, {
        source: app.source,
        provider: app.id,
        // Named by two of its products, it goes by its own name.
        name: need === undefined || need.name === knownAs ? knownAs : app.name,
        parts: [...new Set([...(need?.parts ?? []), kind])],
      });
    }
  }
  if (refused.size > 0) {
    throw new Error(
      `proposePlan refused: ${[...refused].join(" ")}\nIn a part's \`needs\`, name each app by its own name or a product's ("Outlook"), or as \`tools.connectionsAvailable\` gives its \`label\` or \`provider\`, unless it is \`closed\` there. Leave out what is no app to connect, and don't promise what only that could do. Then propose the plan again, whole.`
    );
  }
  return [...found.values()];
};
