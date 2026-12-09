import { readersOfPermissions } from "@grasp-os/connector-microsoft-365/drive-sharing";
import { describe, expect, it } from "vite-plus/test";

// The rule both syncs of a person's own OneDrive name a file's readers by
// (microsoft-365's drive-sharing.ts), at a time the test fixes: what a permission that
// expires, or grants no reading, counts for. The syncs' tests through
// connect pin the rest of it against Graph's answers.

const owner = "0d33dd65-0000-4000-8000-000000000001";
const colleague = "5d33dd65-0000-4000-8000-000000000002";
const sales = "5d33dd65-0000-4000-8000-0000000000aa";
const now = Date.parse("2026-12-09T12:00:00Z");

/** Who one permission makes a reader besides the owner: their IDs or kinds. */
const besidesOwner = (permission: Record<string, unknown>) =>
  readersOfPermissions(owner, { value: [permission] }, now)
    ?.filter((reader) => !("id" in reader && reader.id === owner))
    .map((reader) => ("id" in reader ? reader.id : reader.kind));

/** A grant to the colleague, to read, with `fields`. */
const grant = (fields: Record<string, unknown> = {}) => ({
  roles: ["read"],
  grantedToV2: { user: { id: colleague } },
  ...fields,
});

describe("who a file's permissions make readers", () => {
  it("counts a permission until the moment it expires and never after, one without an expiry or with Microsoft's no-expiry value always, and one whose expiry can't be read never", () => {
    const expiring: Record<string, unknown> = {
      "a second later": "2026-12-09T12:00:01Z",
      "a part of a second later": "2026-12-09T12:00:00.5Z",
      now: "2026-12-09T12:00:00Z",
      "a second before": "2026-12-09T11:59:59Z",
      "later by its offset's hour": "2026-12-09T13:30:00+01:00",
      "before by its offset's hour": "2026-12-09T12:30:00+01:00",
      "none said": undefined,
      null: null,
      empty: "",
      "DateTime.MinValue": "0001-01-01T00:00:00Z",
      "DateTime.MinValue with an offset": "0001-01-01T00:00:00+00:00",
      "a date alone": "2026-12-10",
      words: "next week",
      "no offset": "2026-12-10T12:00:00",
      "no such month": "2026-13-01T12:00:00Z",
    };
    expect(
      Object.fromEntries(
        Object.entries(expiring).map(([name, expirationDateTime]) => [
          name,
          besidesOwner(grant({ expirationDateTime })),
        ])
      )
    ).toStrictEqual({
      "a second later": [colleague],
      "a part of a second later": [colleague],
      now: [],
      "a second before": [],
      "later by its offset's hour": [colleague],
      "before by its offset's hour": [],
      "none said": [colleague],
      null: [colleague],
      empty: [colleague],
      "DateTime.MinValue": [colleague],
      "DateTime.MinValue with an offset": [colleague],
      "a date alone": [],
      words: [],
      "no offset": [],
      "no such month": [],
    });
  });

  it("counts an expired link, and an expired link for specific people, for nobody", () => {
    const expired = "2026-12-09T11:00:00Z";
    expect({
      anyone: besidesOwner({
        roles: ["read"],
        link: { scope: "anonymous", type: "view" },
        expirationDateTime: expired,
      }),
      people: besidesOwner(
        grant({
          link: { scope: "users", type: "view" },
          grantedToV2: null,
          grantedToIdentitiesV2: [{ user: { id: colleague } }],
          expirationDateTime: expired,
        })
      ),
    }).toStrictEqual({ anyone: [], people: [] });
  });

  it("counts a permission's grantees only where a role lets them read the item: read or write; none listed, an empty list, owner or a role Microsoft doesn't list, nobody", () => {
    const roles: Record<string, unknown> = {
      read: ["read"],
      write: ["write"],
      "read beside one unknown": ["sp.limited access", "read"],
      "none said": undefined,
      null: null,
      empty: [],
      owner: ["owner"],
      unknown: ["sp.limited access"],
      "in another case": ["Read"],
    };
    expect(
      Object.fromEntries(
        Object.entries(roles).map(([name, each]) => [
          name,
          besidesOwner({ ...grant(), roles: each }),
        ])
      )
    ).toStrictEqual({
      read: [colleague],
      write: [colleague],
      "read beside one unknown": [colleague],
      "none said": [],
      null: [],
      empty: [],
      owner: [],
      unknown: [],
      "in another case": [],
    });
  });

  it("names the owner whatever the permissions say, and nobody for a grantee with an empty ID, a user's or a group's", () => {
    expect({
      none: readersOfPermissions(owner, { value: [] }, now),
      empty: besidesOwner({
        roles: ["read"],
        grantedToV2: { user: { id: "" }, group: { id: "" } },
        grantedToIdentitiesV2: [{ user: { id: "" } }, { group: { id: "" } }],
      }),
      group: besidesOwner({
        roles: ["read"],
        grantedToV2: { group: { id: sales } },
      }),
    }).toStrictEqual({
      none: [{ kind: "account", id: owner }],
      empty: [],
      group: [sales],
    });
  });
});
