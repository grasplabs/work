import { isRedirect } from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import { Route as settingsIndex } from "../routes/_shell.settings.index.tsx";
import { Route as settings } from "../routes/_shell.settings.tsx";
import { Route as webhooks } from "../routes/_shell.workflows.webhooks.tsx";
import { groupedSectionsFor, sectionsFor } from "./sections.ts";

// Who sees which Settings sections: the filter the in-page list and,
// later, the Sidebar both read.

const ids = (viewer: Parameters<typeof sectionsFor>[0]): string[] =>
  sectionsFor(viewer).map((section) => section.id);

/** Where `route` sends someone of `role` who opens it, if anywhere. */
const opens = (
  route: typeof settingsIndex | typeof settings | typeof webhooks,
  role: "admin" | "builder" | "user",
  { pathname = "", staff = false } = {}
): unknown => {
  try {
    // SAFETY: what the route's check reads: who is signed in, and the address.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    route.options.beforeLoad?.({
      context: { identity: { role, staff } },
      location: { pathname },
    } as never);
  } catch (error) {
    return isRedirect(error) ? error.options.to : error;
  }
  return undefined;
};

/** The sections someone of `role` is sent away from. */
const refused = (role: "admin" | "builder" | "user", staff = false): string[] =>
  sectionsFor({ role: "admin", personalAvailable: true })
    .filter(
      ({ href }) =>
        opens(settings, role, { pathname: href, staff }) === "/settings/profile"
    )
    .map(({ id }) => id);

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

  it("lists Personal AI for eligible members and Organization AI for admins", () => {
    expect(ids({ role: "user", personalAvailable: true })).toContain(
      "personal-ai"
    );
    expect(ids({ role: "admin", personalAvailable: true })).toContain(
      "ai-providers"
    );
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

  it("lists Chat apps under Workspace for admins", () => {
    const workspace = groupedSectionsFor({ role: "admin" }).find(
      ({ group }) => group.id === "workspace"
    );
    expect(workspace?.sections.find(({ id }) => id === "chat-apps")?.href).toBe(
      "/settings/chat-apps"
    );
  });

  it("sends whoever a section isn't for to their profile, but lets everyone read the workspace", () => {
    const admins = [
      "members",
      "teams",
      "chat-apps",
      "ai-providers",
      "audit",
      "billing",
    ];
    expect({
      admin: refused("admin"),
      staff: refused("admin", true),
      builder: refused("builder"),
      member: refused("user"),
    }).toStrictEqual({
      admin: [],
      staff: ["personal-ai"],
      builder: admins,
      member: admins,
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
