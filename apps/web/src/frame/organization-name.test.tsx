// @vitest-environment happy-dom

import type { Organization } from "@grasp-os/shared/organization";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vite-plus/test";

import { tabOn } from "../test-core.ts";
import {
  organizationNameOf,
  organizationRenamed,
  useOrganizationName,
} from "./organization-name.tsx";

// The organization's name in the sidebar, read from core before the frame
// showed against core's answer, faked: the organization's name from the
// first render; "Grasp" when it has none or core can't say; a rename saved
// on the page since in its place.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const organizationNamed = (name: string): Organization => ({
  name,
  timeZone: "Europe/Amsterdam",
  dataRegion: "eu",
  signInDomains: [],
  inbox: null,
  logo: null,
});

/**
 * The name shown on the first render after core answered `organization`'s
 * read, then after `then` (a rename on the page, say) ran.
 */
const textWith = async (
  organization: () => Promise<Organization>,
  then?: () => void
): Promise<{ first: string; after: string }> => {
  const read = await organizationNameOf(
    tabOn({ organization: { get: organization } })
  );
  const Name = () => (
    <span data-slot="organization-name">{useOrganizationName(read)}</span>
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const text = () =>
    host.querySelector('[data-slot="organization-name"]')?.textContent ?? "";
  act(() => {
    root.render(<Name />);
  });
  const first = text();
  if (then !== undefined) {
    act(then);
  }
  const after = text();
  act(() => {
    root.unmount();
  });
  host.remove();
  return { first, after };
};

describe("the organization's name in the sidebar", () => {
  it("names the organization from the first render, its new name once renamed, not a rename from before it was read, and Grasp alone when it has none or core can't say", async () => {
    // Renamed on an earlier visit: what was read since is newer.
    organizationRenamed("Noordkade Group");
    expect({
      named: await textWith(
        async () =>
          await Promise.resolve(organizationNamed("Noordkade Finance"))
      ),
      unnamed: await textWith(
        async () => await Promise.resolve(organizationNamed("  "))
      ),
      unanswered: await textWith(async () => {
        await Promise.resolve();
        throw new Error("Core couldn't say just now.");
      }),
      renamed: await textWith(
        async () =>
          await Promise.resolve(organizationNamed("Noordkade Finance")),
        () => {
          organizationRenamed("Noordkade Holding");
        }
      ),
    }).toStrictEqual({
      named: { first: "Noordkade Finance", after: "Noordkade Finance" },
      unnamed: { first: "Grasp", after: "Grasp" },
      unanswered: { first: "Grasp", after: "Grasp" },
      renamed: { first: "Noordkade Finance", after: "Noordkade Holding" },
    });
  });
});
