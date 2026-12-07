import type { AdminCommand } from "@grasp-os/shared/admin-command";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { adminDatabase } from "../../deployer/src/db/act.ts";
import { clients } from "../../deployer/src/db/schema.ts";
import { mockAccess } from "../../deployer/test/access.ts";
import { livePlacedClient, placedRelease } from "../../deployer/test/placed.ts";
import { useStoreSecrets } from "../../deployer/test/secrets-store.ts";
import { emptyAdminSnapshot } from "../../deployer/test/snapshots.ts";
import { commandFn } from "../src/clients/command-functions.ts";
import { mockCloudflare } from "./cloudflare.ts";
import { callServerFn } from "./pages.ts";

// Steering a client's onboarding from its pages (src/clients/commands.ts).
// The ways it can fail, tried first: a caller Access doesn't vouch for, a
// command the admin couldn't make, an organization that isn't the one
// asked for (or isn't deployed), and a company that keeps Grasp's staff
// out. Each client's core is the fake's: it checks the signature with
// that client's own key for commands, as core does (core's
// src/admin-command.ts, whose own tests try the signature's attacks and
// deliver the same command twice).

const token = "test-deployer-token-admin-commands-7c2d9a";

const cloudflare = mockCloudflare(token);
mockAccess();

const db = adminDatabase(env.DB);
const staff = { email: "ops@grasp.test" };

/** An active client running a new release, as a deploy made it live. */
const liveClient = async () => {
  const release = await placedRelease("feat(core): commands");
  const clientId = `client-${crypto.randomUUID().slice(0, 8)}`;
  const { core } = await livePlacedClient(cloudflare, release, {
    id: clientId,
    name: `Noordkade ${clientId}`,
    signIn: null,
  });
  core.admin = emptyAdminSnapshot("Noordkade");
  return { clientId, core };
};

const pause: AdminCommand = { type: "onboarding.pause", payload: {} };

/** Gives `command` to `clientId`'s onboarding under `id` (a retry's issued at `issuedAt`), as staff (or as nobody, for null). */
const give = async (
  clientId: string,
  command: AdminCommand,
  email: string | null = staff.email,
  id: string = crypto.randomUUID(),
  issuedAt?: string
) =>
  await callServerFn(commandFn, { clientId, id, issuedAt, command }, { email });

describe("commands from an organization's pages", () => {
  useStoreSecrets({ deployer: token });

  beforeEach(async () => {
    await db
      .update(clients)
      .set({ status: "offboarded" })
      .where(eq(clients.status, "active"));
  });

  it("go to no core for a caller Access doesn't vouch for, a command the admin can't make, an id that isn't one, or an organization not deployed", async () => {
    const { clientId, core } = await liveClient();
    const offboarded = await liveClient();
    await db
      .update(clients)
      .set({ status: "offboarded" })
      .where(eq(clients.id, offboarded.clientId));

    const outcomes = await Promise.all([
      give(clientId, pause, null)
        .then(() => "answered")
        .catch(() => "refused"),
      give("x".repeat(64), pause)
        .then(() => "answered")
        .catch(() => "refused"),
      give(clientId, {
        type: "onboarding.remind",
        payload: { people: [] },
      })
        .then(() => "answered")
        .catch(() => "refused"),
      give(clientId, pause, staff.email, "again")
        .then(() => "answered")
        .catch(() => "refused"),
      give(offboarded.clientId, pause).then(({ refused }) => ({ refused })),
      give("no-such-client", pause).then(({ refused }) => ({ refused })),
    ]);
    expect({
      outcomes,
      sent: core.commands.length + offboarded.core.commands.length,
    }).toStrictEqual({
      outcomes: [
        "refused",
        "refused",
        "refused",
        "refused",
        { refused: "not_deployed" },
        { refused: "not_deployed" },
      ],
      sent: 0,
    });
  });

  it("go to the organization asked for alone, signed with its own key, under the id the page gave, naming the staff member", async () => {
    const asked = await liveClient();
    const other = await liveClient();
    const remind: AdminCommand = {
      type: "onboarding.remind",
      payload: { people: ["lisa", "tom"] },
    };
    const remindId = crypto.randomUUID();
    const pauseId = crypto.randomUUID();

    const before = Date.now();
    const reminded = await give(asked.clientId, remind, staff.email, remindId);
    const paused = await give(asked.clientId, pause, staff.email, pauseId);
    // Given again after an answer that didn't come: the same id, issued
    // when the admin first issued it, so core applies it once (core's
    // src/admin-command.ts).
    const again = await give(
      asked.clientId,
      pause,
      staff.email,
      pauseId,
      paused.issuedAt
    );
    expect({
      answers: [reminded, paused, again].map(({ refused }) => refused),
      commands: asked.core.commands.map(({ type, payload, staff: by }) => ({
        type,
        payload,
        by: by.email,
      })),
      ids: asked.core.commands.map(({ id }) => id),
      // Issued by the admin as it delivered them, the retry when its first was.
      issued: asked.core.commands.map(({ issuedAt }) => issuedAt),
      byAdmin: Date.parse(paused.issuedAt) >= before,
      other: other.core.commands.length,
    }).toStrictEqual({
      answers: [null, null, null],
      commands: [
        { ...remind, by: staff.email },
        { ...pause, by: staff.email },
        { ...pause, by: staff.email },
      ],
      ids: [remindId, pauseId, pauseId],
      issued: [reminded.issuedAt, paused.issuedAt, paused.issuedAt],
      byAdmin: true,
      other: 0,
    });
  });

  it("say why the company's core didn't apply one", async () => {
    const { clientId, core } = await liveClient();
    const askIn: AdminCommand = {
      type: "onboarding.ask_in",
      payload: { team: "labs" },
    };
    /** What the page is told when core refuses with `refusal`. */
    const toldFor = async (refusal: { status: number; code: string }) => {
      core.commandRefusal = refusal;
      const { refused } = await give(clientId, askIn);
      return { refused };
    };
    const answers = [
      await toldFor({ status: 403, code: "org_settings.staff_access_off" }),
      // A core of a release before the switch, its staff window closed.
      await toldFor({ status: 403, code: "onboarding.staff_only" }),
      await toldFor({ status: 409, code: "admin.command_pending" }),
      await toldFor({ status: 409, code: "onboarding.no_team" }),
      await toldFor({ status: 409, code: "onboarding.no_address" }),
      await toldFor({ status: 409, code: "onboarding.reminder_not_owed" }),
      await toldFor({ status: 500, code: "request.failed" }),
    ];
    expect(answers).toStrictEqual([
      { refused: "shut_out" },
      { refused: "older_release" },
      { refused: "pending" },
      { refused: "onboarding.no_team" },
      { refused: "onboarding.no_address" },
      { refused: "onboarding.reminder_not_owed" },
      { refused: "not_answered" },
    ]);
  });
});
