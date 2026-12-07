import { sha256Hex, toBase64Url } from "@grasp-os/shared/encoding";
import type { AppId } from "@grasp-os/shared/ids";
import { and, eq, gt, inArray, lte } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import type { FrameGrant } from "./app-hosts.ts";
import { appFrameCodes } from "./db/core/schema.ts";
import type { FrameRun } from "./page-delivery.ts";

// The one-time codes, keys and seals a frame opens and enters an App's
// address with (app-hosts.ts), and the links it saves a file through
// (app-file-route.ts), kept in core's database by their hash:
// one row each, taken at most once (`DELETE … RETURNING`, one statement,
// so two takers can't both have it), useless a minute after it was made,
// and swept as new ones are kept. Nothing of them lives in an object
// that a deploy updates late, so every release reads and takes them
// alike.
//
// A key enters only for the document its own open served: that open
// binds it to a value the document's start-up script alone holds
// (`binding`), and the entry's two steps must show it. Another person's
// key, replayed by App code elsewhere, has no such value to show.

/** Fresh random bits for a code, key, seal or binding: 96 of them. */
export const frameSecret = (): string =>
  toBase64Url(crypto.getRandomValues(new Uint8Array(12)));

/** What a grant's build runs on (page-delivery.ts), as it is kept. */
const runSchema: z.ZodType<FrameRun> = z.union([
  z.strictObject({
    kind: z.literal("release"),
    build: z.strictObject({ artifact: z.string(), version: z.number() }),
  }),
  z.strictObject({ kind: z.literal("draft"), artifact: z.string() }),
]);

/** A row's grant, as it is kept. */
const grantSchema = z.strictObject({
  userId: z.string(),
  sessionId: z.string(),
  host: z.string(),
  frame: z.string(),
  artifact: z.string(),
  updates: z.boolean(),
  run: runSchema.nullable(),
  until: z.number(),
});

/**
 * What a save link (`save`) saves: file `file` of files resource
 * `resource`, for the session that asked, on its App's host, read as the
 * release's build its frame runs.
 */
export interface SaveGrant {
  readonly userId: string;
  readonly sessionId: string;
  readonly host: string;
  readonly build: { readonly artifact: string; readonly version: number };
  readonly resource: string;
  readonly file: string;
}

const saveGrantSchema: z.ZodType<SaveGrant> = z.strictObject({
  userId: z.string(),
  sessionId: z.string(),
  host: z.string(),
  build: z.strictObject({ artifact: z.string(), version: z.number() }),
  resource: z.string(),
  file: z.string(),
});

/**
 * How long a save link may wait to be followed: its frame's start-up
 * script follows it as soon as core hands it over.
 */
export const saveLinkMs = 30_000;

const db = (env: Pick<Env, "DB">) => drizzle(env.DB);

/**
 * How many codes past their minute one keep sweeps at most: a burst of
 * old ones is swept over the keeps that follow, never all by one.
 */
export const frameCodesSweptPerOpen = 100;

/**
 * Keeps `rows`, and sweeps up to `frameCodesSweptPerOpen` codes past their
 * minute, found by the index on `expires_at`, in the same batch: every
 * code kept, whatever its use, sweeps, so none outlives its minute by
 * more than the keeps that follow it.
 */
const keepSwept = async (
  env: Pick<Env, "DB">,
  rows: [
    typeof appFrameCodes.$inferInsert,
    ...(typeof appFrameCodes.$inferInsert)[],
  ]
): Promise<void> => {
  const kept = db(env);
  await kept.batch([
    kept
      .delete(appFrameCodes)
      .where(
        inArray(
          appFrameCodes.hash,
          kept
            .select({ hash: appFrameCodes.hash })
            .from(appFrameCodes)
            .where(lte(appFrameCodes.expiresAt, Date.now()))
            .limit(frameCodesSweptPerOpen)
        )
      ),
    kept.insert(appFrameCodes).values(rows),
  ]);
};

/** Keeps an open's code and its key (each by its hash) for `grant` (`keepSwept`). */
export const keepFrameCodes = async (
  env: Pick<Env, "DB">,
  app: AppId,
  { code, key }: { code: string; key: string },
  grant: FrameGrant
): Promise<void> => {
  const shared = {
    appId: app,
    userId: grant.userId,
    grant: JSON.stringify(grant),
    expiresAt: grant.until,
  };
  await keepSwept(env, [
    { hash: code, use: "open", key, ...shared },
    { hash: key, use: "enter", ...shared },
  ]);
};

/** Takes away the key whose hash is `key`: nothing enters with it any more. */
export const dropFrameKey = async (
  env: Pick<Env, "DB">,
  key: string
): Promise<void> => {
  await db(env)
    .delete(appFrameCodes)
    .where(and(eq(appFrameCodes.hash, key), eq(appFrameCodes.use, "enter")));
};

/**
 * What the code whose hash is `hash` opens, once, on `host`, with the hash
 * of its key, and whether `by` (the session the open's cookie names)
 * entered already: then, or when it isn't this host's, the key goes too,
 * as nothing may enter with it. Undefined for a code never kept, taken
 * already, past its time or of another host.
 */
export const takeFrameOpen = async (
  env: Pick<Env, "DB">,
  hash: string,
  host: string,
  by: Pick<FrameGrant, "userId" | "sessionId"> | undefined
): Promise<
  { grant: FrameGrant; key: string; entered: boolean } | undefined
> => {
  const [row] = await db(env)
    .delete(appFrameCodes)
    .where(
      and(
        eq(appFrameCodes.hash, hash),
        eq(appFrameCodes.use, "open"),
        gt(appFrameCodes.expiresAt, Date.now())
      )
    )
    .returning({ grant: appFrameCodes.grant, key: appFrameCodes.key });
  if (row === undefined) {
    return undefined;
  }
  const grant = grantSchema.parse(JSON.parse(row.grant));
  const key = row.key ?? "";
  const entered =
    by?.userId === grant.userId && by.sessionId === grant.sessionId;
  if (entered || grant.host !== host) {
    await dropFrameKey(env, key);
  }
  return grant.host === host ? { grant, key, entered } : undefined;
};

/**
 * Binds the key whose hash is `key` to the document its open serves now:
 * a fresh value that document's start-up script alone is handed, whose
 * hash the entry must show (`takeFrameKey`).
 */
export const bindFrameKey = async (
  env: Pick<Env, "DB">,
  key: string
): Promise<string> => {
  const binding = frameSecret();
  await db(env)
    .update(appFrameCodes)
    .set({ binding: await sha256Hex(binding) })
    .where(and(eq(appFrameCodes.hash, key), eq(appFrameCodes.use, "enter")));
  return binding;
};

/**
 * What the key (`enter`) or the seal (`seal`) whose hash is `hash` enters,
 * once, shown with `binding`, the value its document's start-up script
 * holds: gone as it is taken, and undefined for one never kept, never
 * bound, bound to another document, taken already or past its time.
 */
export const takeFrameKey = async (
  env: Pick<Env, "DB">,
  use: "enter" | "seal",
  hash: string,
  binding: string
): Promise<FrameGrant | undefined> => {
  const [row] = await db(env)
    .delete(appFrameCodes)
    .where(
      and(
        eq(appFrameCodes.hash, hash),
        eq(appFrameCodes.use, use),
        eq(appFrameCodes.binding, await sha256Hex(binding)),
        gt(appFrameCodes.expiresAt, Date.now())
      )
    )
    .returning({ grant: appFrameCodes.grant });
  return row === undefined
    ? undefined
    : grantSchema.parse(JSON.parse(row.grant));
};

/**
 * Keeps the seal whose hash is `hash`, which finishes the entry `grant`
 * began once its frame forgot what its address kept, bound to the same
 * document as its key (`binding`).
 */
export const keepFrameSeal = async (
  env: Pick<Env, "DB">,
  app: AppId,
  hash: string,
  grant: FrameGrant,
  binding: string
): Promise<void> => {
  await keepSwept(env, [
    {
      hash,
      use: "seal",
      appId: app,
      userId: grant.userId,
      grant: JSON.stringify(grant),
      binding: await sha256Hex(binding),
      expiresAt: grant.until,
    },
  ]);
};

/**
 * Keeps the renewal key whose hash is `hash` (`renew`), which gives a
 * frame of App `app` at `grant`'s host that entered for its person before
 * the cookie of their session now: once, within its minute
 * (`keepSwept`).
 */
export const keepFrameRenewal = async (
  env: Pick<Env, "DB">,
  app: AppId,
  hash: string,
  grant: FrameGrant
): Promise<void> => {
  await keepSwept(env, [
    {
      hash,
      use: "renew",
      appId: app,
      userId: grant.userId,
      grant: JSON.stringify(grant),
      expiresAt: grant.until,
    },
  ]);
};

/**
 * What the renewal key whose hash is `hash` renews, once, on `host`: gone
 * as it is taken, and undefined for one never kept, taken already, past
 * its time or of another host.
 */
export const takeFrameRenewal = async (
  env: Pick<Env, "DB">,
  hash: string,
  host: string
): Promise<FrameGrant | undefined> => {
  const [row] = await db(env)
    .delete(appFrameCodes)
    .where(
      and(
        eq(appFrameCodes.hash, hash),
        eq(appFrameCodes.use, "renew"),
        gt(appFrameCodes.expiresAt, Date.now())
      )
    )
    .returning({ grant: appFrameCodes.grant });
  const grant =
    row === undefined ? undefined : grantSchema.parse(JSON.parse(row.grant));
  return grant?.host === host ? grant : undefined;
};

/**
 * Keeps the save link whose hash is `hash` for `grant` (`keepSwept`), of
 * App `app`: followed once, within `saveLinkMs`.
 */
export const keepFrameSave = async (
  env: Pick<Env, "DB">,
  app: AppId,
  hash: string,
  grant: SaveGrant
): Promise<void> => {
  await keepSwept(env, [
    {
      hash,
      use: "save",
      appId: app,
      userId: grant.userId,
      grant: JSON.stringify(grant),
      expiresAt: Date.now() + saveLinkMs,
    },
  ]);
};

/**
 * What the save link whose hash is `hash` saves, once, on `host`: gone as
 * it is taken, and undefined for one never kept, taken already, past its
 * time or of another host.
 */
export const takeFrameSave = async (
  env: Pick<Env, "DB">,
  hash: string,
  host: string
): Promise<SaveGrant | undefined> => {
  const [row] = await db(env)
    .delete(appFrameCodes)
    .where(
      and(
        eq(appFrameCodes.hash, hash),
        eq(appFrameCodes.use, "save"),
        gt(appFrameCodes.expiresAt, Date.now())
      )
    )
    .returning({ grant: appFrameCodes.grant });
  const grant =
    row === undefined
      ? undefined
      : saveGrantSchema.parse(JSON.parse(row.grant));
  return grant?.host === host ? grant : undefined;
};
