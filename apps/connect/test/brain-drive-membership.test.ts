import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  connectAccount,
  heldPicks,
  mailboxAccount,
  someone,
} from "./connect.ts";
import { google, googleDrive, legal, reset, sales } from "./google-drive.ts";
import { syncGrant } from "./google-scopes.ts";
import { fakeProviders } from "./oauth-provider.ts";

// A shared drive must be picked and listed. An incomplete listing must
// neither erase existing data nor admit a new drive. An admin can change
// picks during that walk, including picking a drive it already passed.
const providers = fakeProviders();
const { sentToGoogle } = googleDrive(providers);
const feed = "shared-drives";

describe("the Brain's shared drive memberships", () => {
  it("keeps the previous complete list through a failed or partial read and restarts the walk after a new pick", async () => {
    reset();
    const person = someone("admin");
    const connectionId = await connectAccount(
      providers,
      person,
      { ...mailboxAccount("google"), granted: syncGrant },
      { provider: "google", scope: "shared" }
    );
    const pick = async (places: string[]) =>
      await exports.default.pickSyncPlaces({
        person,
        connectionId,
        feed,
        from: await heldPicks(connectionId, feed),
        places,
        audience: { kind: "everyone" },
      });
    const sync = async () => {
      const { picks } = await exports.default.syncBrainSources({
        connections: [connectionId],
        syncs: [`google-workspace/${feed}`],
        dropped: [],
      });
      return picks.map(({ places, version }) => ({
        places: places.toSorted(),
        version,
      }));
    };

    expect({ picks: await sync(), calls: sentToGoogle() }).toStrictEqual({
      picks: [{ places: [], version: 0 }],
      calls: [],
    });

    // An existing pick predates the first membership walk. Failure is
    // no evidence it left the account, but cannot start a source either.
    await pick([sales.id]);
    google.failures = [{ status: 500 }];
    expect({
      picks: await sync(),
      calls: sentToGoogle().map(({ pathname }) => pathname),
    }).toStrictEqual({
      picks: [{ places: [sales.id], version: 1 }],
      calls: ["/drive/v3/drives"],
    });

    // Changing the picks makes the listing due immediately. It confirms
    // Sales alone, leaving both admin choices intact.
    await pick([sales.id, legal.id]);
    google.drives = [sales];
    const confirmed = { places: [sales.id], version: 3 };
    const picks = await sync();
    const unchanged = await pick([sales.id, legal.id]);
    const saved = await heldPicks(connectionId, feed);
    expect({ picks, unchanged, saved: saved.toSorted() }).toStrictEqual({
      picks: [confirmed],
      unchanged: confirmed,
      saved: [legal.id, sales.id],
    });

    // A read ends after 50 pages. Legal is back on the first, which
    // must not admit it before the end. Sales is now unpicked.
    const pending = { places: [], version: 4 };
    const edited = await pick([legal.id]);
    google.drives = [
      legal,
      sales,
      ...Array.from({ length: 5000 }, (_, index) => ({
        id: `drive-${index}`,
        name: `Drive ${index}`,
      })),
    ];
    expect({ edited, partial: await sync() }).toStrictEqual({
      edited: pending,
      partial: [pending],
    });

    // Replacing Legal with Sales needs a fresh listing. A stale cursor
    // would miss Sales, and a stale page could admit Legal. The old
    // membership cannot admit Sales again before a new listing ends.
    const replaced = await pick([sales.id]);
    google.drives = [sales, legal];
    const before = sentToGoogle().length;
    expect({
      replaced,
      picks: await sync(),
      cursors: sentToGoogle()
        .slice(before)
        .filter(({ pathname }) => pathname === "/drive/v3/drives")
        .map(({ searchParams }) => searchParams.get("pageToken")),
    }).toStrictEqual({
      replaced: { places: [], version: 5 },
      picks: [{ places: [sales.id], version: 6 }],
      cursors: [null],
    });
  });
});
