import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { oneDrivePages, run } from "./brain-sync-outbox.ts";
import {
  finds,
  idp,
  markerOf,
  ownSourcesOnly,
  setUpTime,
} from "./brain-sync-world.ts";
import {
  connectedDirectory,
  directoryHolds,
  directoryUser as user,
} from "./directory.ts";
import { mockIdpWith } from "./idp.ts";
import { runClockTask } from "./maintenance.ts";
import { acmeTenant, entraClient } from "./sign-in-config.ts";
import {
  entraPerson,
  openRpc,
  signedIn,
  whoami,
  withSignIn,
} from "./sign-in.ts";

mockIdpWith(idp);

// The Brain's sync of a person's own connection while the directory has
// them suspended (GRA-2143, slice 3c of GRA-2056): their token is used for
// nothing in the background, their sources wait where they were, and the
// sync goes on from there once the suspension lifts. The shared world,
// fakes and clock are in test/brain-sync-world.ts.

const dayMs = 24 * 60 * 60 * 1000;
let days = 0;
/** The directory's daily read, a read later than the last. */
const directoryRead = async (): Promise<void> => {
  days += 2;
  await runClockTask(
    "directory.people",
    {},
    new Date(Date.now() + days * dayMs)
  );
};

/** Someone who signed in with Microsoft under a directory object ID, as a member. */
const memberInDirectory = async () => {
  const person = entraPerson(acmeTenant, "acme.test", {
    oid: crypto.randomUUID(),
  });
  const session = await signedIn(idp, "microsoft", person, {
    coreEnv: withSignIn({
      admins: [String(person.email)],
      entra: { tenantId: acmeTenant, clientId: entraClient.id },
    }),
  });
  const { userId } = await whoami(session);
  await env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
    .bind(userId)
    .run();
  const { core, closed } = await openRpc(session);
  return { session, userId, person, core, closed, api: core.authenticate() };
};

describe("OneDrive sync of a suspended member", () => {
  beforeEach(ownSourcesOnly);
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    "reads nothing of their own connection while the directory has them suspended, and goes on from where it was once it lifts",
    setUpTime,
    async () => {
      await connectedDirectory(idp);
      const owner = await memberInDirectory();
      const oid = String(owner.person.oid);
      const [first, meanwhile] = [markerOf(), markerOf()];
      const { box, offer } = await oneDrivePages(owner);
      offer([{ id: "m1", text: `Note ${first}` }]);
      await run(box);
      const before = await finds(owner.userId, first);
      // Turned off in the directory: suspended.
      await directoryHolds([user({ id: oid, accountEnabled: false })]);
      await directoryRead();
      // A new file arrives while the member is suspended.
      offer([{ id: "m2", text: `Note ${meanwhile}` }]);
      await run(box);
      // Turned on again: lifted, and nothing synced in between.
      await directoryHolds([user({ id: oid })]);
      await directoryRead();
      const notYet = await finds(owner.userId, meanwhile);
      await run(box);

      expect({
        before,
        notYet,
        afterLift: await finds(owner.userId, meanwhile),
      }).toStrictEqual({ before: true, notYet: false, afterLift: true });
    }
  );
});
