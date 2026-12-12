import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { formatList } from "../format.ts";

/**
 * What an App's permission to read the Brain reads, as admins and builders
 * choose and review it: "The company's Brain" alone, or with the teams it
 * names by their names, as the page's language lists them ("The company's
 * Brain and HR"); a team not in `teamNames` by its ID. Naming teams closes
 * the App to everyone outside them, so it is never left to the
 * permission's ID.
 */
export const brainGrantName = (
  teams: readonly string[],
  teamNames: ReadonlyMap<string, string>
): string =>
  formatList([
    i18n._(msg`The company's Brain`),
    ...teams.map((id) => teamNames.get(id) ?? id),
  ]);
