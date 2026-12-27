// @vitest-environment happy-dom

import type { Organization } from "@grasp-os/shared/organization";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  RouterContextProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vite-plus/test";

import type { CoreConnection } from "../core/core-connection.ts";
import { tabOn } from "../testing/test-core.ts";
import {
  organizationRenamed,
  useOrganizationName,
} from "./organization-name.tsx";

// The organization's name in the sidebar against core's answer to its read of the
// organization, faked: the organization's name once core says it;
// "Grasp" when it has none or core can't say; a rename saved on the page
// in its place, in a sidebar mounted again too, and on that connection
// alone.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const router = createRouter({
  routeTree: createRootRoute(),
  history: createMemoryHistory(),
});

const organizationNamed = (name: string): Organization => ({
  name,
  timeZone: "Europe/Amsterdam",
  dataRegion: "eu",
  signInDomains: [],
  inbox: null,
  logo: null,
});

/**
 * Lets everything already settled run: the tab's connection to core, core's
 * answer, and React's render of it.
 */
const settled = async (): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  setTimeout(() => {
    resolve(true);
  }, 0);
  await promise;
};

/** Mounts the name over `core`, and shows it once core answered. */
const mountedOn = async (core: CoreConnection) => {
  const Name = () => (
    <span data-slot="organization-name">{useOrganizationName(core)}</span>
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => {
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterContextProvider router={router}>
          <Name />
        </RouterContextProvider>
      </I18nProvider>
    );
  });
  // The connection opens, core answers, and React renders the answer: a
  // turn each, once the name's read has started as it mounted.
  for (let turn = 0; turn < 5; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await act(settled);
  }
  return {
    text: () =>
      host.querySelector('[data-slot="organization-name"]')?.textContent ?? "",
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
};

/**
 * The name shown once core answered `organization`'s read, and `then` (a
 * rename on the page, say) ran; with `again`, in a sidebar mounted anew
 * after that.
 */
const textWith = async (
  organization: (core: CoreConnection) => Promise<Organization>,
  then?: (core: CoreConnection) => void,
  { again = false } = {}
): Promise<string> => {
  const core: CoreConnection = tabOn({
    organization: { get: async () => await organization(core) },
  });
  let shown = await mountedOn(core);
  if (then !== undefined) {
    act(() => {
      then(core);
    });
  }
  if (again) {
    shown.unmount();
    shown = await mountedOn(core);
  }
  const text = shown.text();
  shown.unmount();
  return text;
};

describe("the organization's name in the sidebar", () => {
  it("names the organization once core says it, and its new name once renamed, also mounted again, on that connection alone, and says Grasp alone when it has none or core can't say", async () => {
    expect({
      named: await textWith(async () => {
        await settled();
        return organizationNamed("Noordkade Finance");
      }),
      unnamed: await textWith(async () => {
        await settled();
        return organizationNamed("  ");
      }),
      unanswered: await textWith(async () => {
        await settled();
        throw new Error("Core couldn't say just now.");
      }),
      renamed: await textWith(
        async () => {
          await settled();
          return organizationNamed("Noordkade Finance");
        },
        (core) => {
          organizationRenamed(core, organizationNamed("Noordkade Group"));
        }
      ),
      // Mounted again after the rename, as on a change of language.
      renamedThenMounted: await textWith(
        async () => {
          await settled();
          return organizationNamed("Noordkade Finance");
        },
        (core) => {
          organizationRenamed(core, organizationNamed("Noordkade Group"));
        },
        { again: true }
      ),
      // Another connection, after the renames on the others.
      otherConnection: await textWith(async () => {
        await settled();
        return organizationNamed("Noordkade Finance");
      }),
      // Renamed while the read is still out: its older answer doesn't undo it.
      renamedFirst: await textWith(async (core) => {
        organizationRenamed(core, organizationNamed("Noordkade Group"));
        await settled();
        return organizationNamed("Noordkade Finance");
      }),
      // A name mounted anew, its read still out: nothing of the names
      // shown before it.
      mountedAgain: await textWith(
        async () => await Promise.withResolvers<Organization>().promise
      ),
    }).toStrictEqual({
      named: "Noordkade Finance",
      unnamed: "Grasp",
      unanswered: "Grasp",
      renamed: "Noordkade Group",
      renamedThenMounted: "Noordkade Group",
      otherConnection: "Noordkade Finance",
      renamedFirst: "Noordkade Group",
      mountedAgain: "Grasp",
    });
  });
});
