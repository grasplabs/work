import {
  isAppNamed,
  isAppNamedIn,
  plainName,
} from "@grasp-os/shared/app-names";
import type { NamedApp } from "@grasp-os/shared/app-names";
import type { ChatPlan, ChatPlanNeed } from "@grasp-os/shared/chat-plans";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import type { ConnectionSummary } from "@grasp-os/shared/connections";
import type { CatalogEntry } from "@grasp-os/shared/connector-catalog";
import { permissionErrors } from "@grasp-os/shared/permissions";

import { entryKey } from "../../connections/hidden-connectors.ts";
import { catalogEntries, offeredAmong } from "../../connections/offered.ts";
import { memberOf } from "../../connections/person.ts";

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

/** The connections `person` can use: the shared ones and their own. */
export const connectionsOf = async (
  env: Env,
  person: ConnectionPerson
): Promise<ConnectionSummary[]> => {
  const listed = await env.CONNECT.listConnections(person);
  return listed.filter(
    ({ scope, ownerUserId }) =>
      scope === "shared" || ownerUserId === person.userId
  );
};

/** The app among `apps` that `name` is: by its ID or its own name, else by a product it reaches. */
const appNamed = (
  apps: readonly NameableApp[],
  name: string
): NameableApp | undefined =>
  apps.find(
    (app) =>
      plainName(app.id) === plainName(name) ||
      isAppNamed({ name: app.name }, name)
  ) ?? apps.find((app) => isAppNamed(app, name));

/** What the person knows `app` by where the agent wrote `name`: the product it names, else the app. */
const knownBy = ({ name: own, products = [] }: NameableApp, name: string) =>
  products.find((product) => isAppNamed({ name: product }, name)) ?? own;

/**
 * The apps a plan may name for `person`, those that do its work first: the
 * ones they have connected, then those whose connection needs signing in to
 * again, then all the catalog offers. One an admin hid is none of them, as
 * nobody connects or uses it. A connected app the catalog doesn't list, or
 * lists another for now (`supersededBy`), still is one.
 */
const nameableApps = async (
  env: Env,
  person: ConnectionPerson
): Promise<NameableApp[]> => {
  const [entries, connections] = await Promise.all([
    catalogEntries(env),
    connectionsOf(env, person).then(
      async (listed) =>
        await offeredAmong(env, listed, ["active", "needs_reauth"])
    ),
  ]);
  const entryOf = new Map(
    entries.map((entry) => [entryKey(entry.source, entry.id), entry])
  );
  const connected = (["active", "needs_reauth"] as const).flatMap((status) =>
    connections
      .filter((connection) => connection.status === status)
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
    ...entries.filter(
      ({ hidden, supersededBy }) => !hidden && supersededBy === undefined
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
  const apps = await nameableApps(env, member.person);
  const found = new Map<string, ChatPlanNeed>();
  const refused = new Set<string>();
  for (const { kind, needs = [] } of plan.parts) {
    for (const name of needs) {
      const app = appNamed(apps, name);
      if (app === undefined) {
        refused.add(refusalOf(apps, name));
        continue;
      }
      const key = entryKey(app.source, app.id);
      const need = found.get(key);
      found.set(key, {
        source: app.source,
        provider: app.id,
        name: need?.name ?? knownBy(app, name),
        parts: [...new Set([...(need?.parts ?? []), kind])],
      });
    }
  }
  if (refused.size > 0) {
    throw new Error(
      `proposePlan refused: ${[...refused].join(" ")}\nIn a part's \`needs\`, name each app by its own name or a product's ("Outlook"), or as \`tools.connectionsAvailable\` gives its \`label\` or \`provider\`. Leave out what is no app to connect, and don't promise what only that could do. Then propose the plan again, whole.`
    );
  }
  return [...found.values()];
};
