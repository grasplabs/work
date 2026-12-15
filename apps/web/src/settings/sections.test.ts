import { isRedirect } from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import { Route as settingsIndex } from "../routes/_shell.settings.index.tsx";
import { Route as settingsWebhooks } from "../routes/_shell.settings.webhooks.tsx";
import { Route as webhooks } from "../routes/_shell.workflows.webhooks.tsx";
import { groupedSectionsFor, sectionsFor } from "./sections.ts";

// Who sees which Settings sections: the filter the in-page list and,
// later, the Sidebar both read.

const ids = (viewer: Parameters<typeof sectionsFor>[0]): string[] =>
  sectionsFor(viewer).map((section) => section.id);

/** Where `route` sends someone of `role` who opens it, if anywhere. */
const opens = (
  route: typeof settingsIndex | typeof settingsWebhooks | typeof webhooks,
  role: "admin" | "builder" | "user"
): unknown => {
  try {
    // SAFETY: what the route's check reads: who is signed in.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    route.options.beforeLoad?.({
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
    expect({
      admin: opens(settingsIndex, "admin"),
      member: opens(settingsIndex, "user"),
    }).toStrictEqual({
      admin: "/settings/workspace",
      member: "/settings/profile",
    });
  });

  it("sends an old link to the webhooks on to the Workflows' for an admin, and to their own profile for anyone else", () => {
    expect({
      admin: opens(settingsWebhooks, "admin"),
      member: opens(settingsWebhooks, "user"),
    }).toStrictEqual({
      admin: "/workflows/webhooks",
      member: "/settings/profile",
    });
  });

  it("opens the Workflows' webhooks to admins alone: anyone else goes to the Workflows", () => {
    expect({
      admin: opens(webhooks, "admin"),
      builder: opens(webhooks, "builder"),
      member: opens(webhooks, "user"),
    }).toStrictEqual({
      admin: undefined,
      builder: "/workflows",
      member: "/workflows",
    });
  });
});
