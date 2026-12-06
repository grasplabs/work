import { isRedirect } from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import { Route as settingsIndex } from "../routes/_shell.settings.index.tsx";
import { groupedSectionsFor, sectionsFor } from "./sections.ts";

// Who sees which Settings sections: the filter the in-page list and,
// later, the Sidebar both read.

const ids = (viewer: Parameters<typeof sectionsFor>[0]): string[] =>
  sectionsFor(viewer).map((section) => section.id);

/** Where Settings sends someone of `role` who opens it. */
const opens = (role: "admin" | "user"): unknown => {
  try {
    // SAFETY: what the route's check reads: who is signed in.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    settingsIndex.options.beforeLoad?.({
      context: { identity: { role } },
    } as never);
  } catch (error) {
    return isRedirect(error) ? error.options.to : error;
  }
  return undefined;
};

describe("Settings sections", () => {
  it("shows someone who isn't an admin their own account alone", () => {
    expect(ids({ role: "user" })).toStrictEqual([
      "profile",
      "appearance",
      "instructions",
      "security",
    ]);
    expect(
      groupedSectionsFor({ role: "builder" }).map(({ group }) => group.id)
    ).toStrictEqual(["account"]);
  });

  it("lists the person's own account first, its profile first in it", () => {
    const admin = { role: "admin" } as const;
    expect({
      groups: groupedSectionsFor(admin).map(({ group }) => group.id),
      first: sectionsFor(admin)[0]?.id,
    }).toStrictEqual({ groups: ["account", "workspace"], first: "profile" });
  });

  it("opens Settings on the workspace for an admin, and on their own profile for anyone else", () => {
    expect({ admin: opens("admin"), member: opens("user") }).toStrictEqual({
      admin: "/settings/workspace",
      member: "/settings/profile",
    });
  });
});
