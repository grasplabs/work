import { versionErrors } from "@grasp-os/shared/app-releases";
import {
  appErrors,
  appPictureMaxBytes,
  appPictureMaxPixels,
  appPicturePath,
  appPicturesPrefix,
  appPictureTypes,
} from "@grasp-os/shared/apps";
import type { AppPictureType } from "@grasp-os/shared/apps";
import {
  authErrors,
  isExpectedError,
  requestErrors,
} from "@grasp-os/shared/errors";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import {
  imageAnimated,
  imageEnded,
  imageHeaderOf,
} from "@grasp-os/shared/image-header";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, eq, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { auditedBatch, outboxedIfChanged } from "../audit/outbox.ts";
import { routeMember } from "../audit/staff-audit.ts";
import { actingNow, identify } from "../auth/identity.ts";
import { apps, appVersions } from "../db/core/schema.ts";
import { errorResponse } from "../http/errors.ts";
import { findVersion } from "../versions/versions.ts";
import {
  appFor,
  appKind,
  changeEntry,
  isPublished,
  pictureKey,
  picturesPrefix,
  publishedSql,
  stillEditableSql,
} from "./apps.ts";

// One picture of each App's published version, for its card, taken once.
// While a builder has the workspace open and the current version has none,
// their browser draws that version's own build in a hidden frame over
// records the small model made up (the web app's card-picture.ts and
// page-picture.ts, picture-samples.ts) and hands core the bytes
// (`setPicture`). Each picture is its own object in the files bucket under
// a new ID (`pictureKey`); the version's row names it, and only that one is
// served, at a path with its ID (`appPicturePath`), so a browser keeps it.
//
// Threat model:
// - Data in the picture: the prompt holds the sealed manifest's declared
//   return shapes and the App's name and description, never a record, test
//   data, the Brain or a connection. Hostile words in those shape at most
//   the sample text on that App's own card. Each answer is kept only when
//   it passes its query's declared shape.
// - The page: it runs in the sandboxed frame with no build its calls run
//   on; its writes,
//   streams, files, links and acts are refused, and a page error means no
//   picture.
// - Cost: only editors trigger it, three captures per version
//   (apps/drafts/preview.ts), each with at most two model calls, never on a
//   path a person waits on.
// - Setting one: only who may publish the App (`appKind.editable`), and the
//   write lands only while that holds (`stillEditableSql`), the version is
//   the current, published one, and it has no picture: of two at once one
//   is kept, the other refused (`app.conflict`) and its object deleted.
// - A file a browser would run: only PNG, JPEG and WebP, told by their
//   header, served as that type with `nosniff` and a policy that runs and
//   loads nothing; refused past 2 MB, past 4000 pixels a side, animated or
//   cut short.
// - Reading it: only someone signed in who may open the App (`appFor`),
//   Grasp staff as an admin, their asking audited (`routeMember`); guests
//   are nobody to it. Removing the App deletes its pictures
//   (removal.ts). Each browser keeps what it was shown (`private`,
//   never a shared cache): someone who lost the App can still find a
//   picture they saw in their own browser's files, but the overview no
//   longer names it, and it shows made-up records, never the App's data.
// - Going unrecorded: each set is one audit event in the batch that names
//   it.

/** That `version` is App `app`'s current one when the statement runs, as SQL. */
const currentSql = (app: AppId, version: number) =>
  sql`EXISTS (SELECT 1 FROM ${apps} WHERE ${apps.id} = ${app} AND ${apps.currentVersion} = ${version})`;

/** Whether `type` is one an App's picture may be: never a GIF. */
const isPictureType = (type: string): type is AppPictureType =>
  appPictureTypes.some((allowed) => allowed === type);

/** `image`, checked: a whole, still PNG, JPEG or WebP within the limits, and its type. */
const checkedPicture = (
  image: unknown
): { bytes: Uint8Array; type: AppPictureType } => {
  if (!(image instanceof Uint8Array) || image.byteLength > appPictureMaxBytes) {
    throw appErrors.create("app.picture_invalid");
  }
  const header = imageHeaderOf(image);
  if (
    header === undefined ||
    !isPictureType(header.type) ||
    header.width < 1 ||
    header.height < 1 ||
    header.width > appPictureMaxPixels ||
    header.height > appPictureMaxPixels ||
    !imageEnded(image, header.type) ||
    imageAnimated(image, header.type)
  ) {
    throw appErrors.create("app.picture_invalid");
  }
  return { bytes: image, type: header.type };
};

/**
 * Deletes the object at `key`, a picture nothing names (any more). It
 * never fails: should the bucket fail, the object is left, served to
 * nobody.
 */
const forget = async (env: Env, key: string): Promise<void> => {
  try {
    await env.FILES.delete(key);
  } catch (error) {
    log.warn("app.picture_forget_failed", { key, ...errorFields(error) });
  }
};

/**
 * Keeps `image` as the picture of `versionInput` of the App `input` names,
 * its current version, published, for `by`, who may publish the App, only
 * while it has none (`app.conflict` once it has), audited: where it is read
 * (`appPicturePath`).
 */
export const setPicture = async (
  env: Env,
  by: Identity,
  input: unknown,
  versionInput: unknown,
  image: unknown
): Promise<string> => {
  // Whoever publishing lets in, as src/versions/publish.ts asks.
  const app = appIdSchema.parse(await appKind.editable(env, by, input));
  const { version } = await findVersion(env, app, versionInput);
  if (!(await isPublished(env, app, version))) {
    throw versionErrors.create("version.unpublished");
  }
  const { bytes, type } = checkedPicture(image);
  const picture = crypto.randomUUID();
  const key = pictureKey(app, version, picture);
  await env.FILES.put(key, bytes, { httpMetadata: { contentType: type } });
  const db = drizzle(env.DB);
  let changed: { version: number }[];
  try {
    [changed] = await auditedBatch(env, db, [
      db
        .update(appVersions)
        .set({ picture })
        .where(
          and(
            eq(appVersions.appId, app),
            eq(appVersions.version, version),
            isNull(appVersions.picture),
            currentSql(app, version),
            publishedSql(app, version),
            stillEditableSql(env, app, by)
          )
        )
        .returning({ version: appVersions.version }),
      outboxedIfChanged(
        db,
        changeEntry(by, "app.version.picture_set", app, {
          version,
          picture,
          type,
          bytes: bytes.byteLength,
        })
      ),
    ]);
  } catch (error) {
    await forget(env, key);
    throw error;
  }
  if (changed.length === 0) {
    await forget(env, key);
    // Taken away since it was checked: refused as such.
    await appKind.editable(env, await actingNow(env, by), app);
    if (!(await isPublished(env, app, version))) {
      throw versionErrors.create("version.unpublished");
    }
    throw appErrors.create("app.conflict");
  }
  return appPicturePath(app, version, picture);
};

/** The picture `version` of App `app` has, or null while it has none. */
export const pictureOf = async (
  env: Env,
  app: AppId,
  version: number
): Promise<string | null> => {
  const row = await drizzle(env.DB)
    .select({ picture: appVersions.picture })
    .from(appVersions)
    .where(and(eq(appVersions.appId, app), eq(appVersions.version, version)))
    .get();
  return row?.picture ?? null;
};

/**
 * Deletes every picture of App `app`'s versions, as its removal does
 * (removal.ts).
 */
export const deletePictures = async (env: Env, app: AppId): Promise<void> => {
  const prefix = picturesPrefix(app);
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- page after page
    const listed = await env.FILES.list({ prefix, limit: 1000 });
    if (listed.objects.length === 0) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- page after page
    await env.FILES.delete(listed.objects.map(({ key }) => key));
    if (!listed.truncated) {
      return;
    }
  }
};

/** `/api/app-pictures/<app>/<version>/<picture>`: a picture of an App version. */
const picturePattern = new RegExp(
  `^${appPicturesPrefix}(?<app>[^/]+)/(?<version>[1-9]\\d{0,8})/(?<picture>[^/]+)$`,
  "u"
);

/** `part` decoded from a path; `undefined` for one that isn't encoded right. */
const decoded = (part: string): string | undefined => {
  try {
    return decodeURIComponent(part);
  } catch {
    return undefined;
  }
};

/**
 * Whether `person` may open App `app` (`appFor`, as `apps.get` asks):
 * false for one it isn't there for, whatever the reason.
 */
const mayOpen = async (
  env: Env,
  person: Identity,
  app: string
): Promise<boolean> => {
  try {
    await appFor(env, person, app, "user");
    return true;
  } catch (error) {
    if (isExpectedError(error)) {
      return false;
    }
    throw error;
  }
};

/**
 * The picture of an App version, to a signed-in member who may open the
 * App, as the type core found, kept by their browser: the path names the
 * picture, so what it serves never changes. Anyone not signed in is told
 * to; anyone else, and any picture the version doesn't name, is not
 * found. Undefined for any other path.
 */
export const appPictureResponse = async (
  pathname: string,
  request: Request,
  env: Env,
  requestId: string
): Promise<Response | undefined> => {
  const match = picturePattern.exec(pathname)?.groups;
  if (match === undefined) {
    return undefined;
  }
  const notFound = () =>
    errorResponse(404, requestErrors.create("request.not_found"), requestId);
  const app = decoded(match.app ?? "");
  const version = Number(match.version);
  const picture = decoded(match.picture ?? "");
  if (request.method !== "GET" || app === undefined || picture === undefined) {
    return notFound();
  }
  const person = await routeMember(
    env,
    await identify(env, request.headers),
    "app.picture",
    { app, version }
  );
  if (person === undefined) {
    return errorResponse(
      401,
      authErrors.create("auth.unauthenticated"),
      requestId
    );
  }
  if (!(await mayOpen(env, person, app))) {
    return notFound();
  }
  const id = appIdSchema.parse(app);
  const row = await drizzle(env.DB)
    .select({ picture: appVersions.picture })
    .from(appVersions)
    .where(and(eq(appVersions.appId, id), eq(appVersions.version, version)))
    .get();
  // The one the row names now, never another set's.
  const kept =
    row?.picture === picture
      ? await env.FILES.get(pictureKey(id, version, picture))
      : null;
  // Its type as it was found, kept with these very bytes.
  const type = kept?.httpMetadata?.contentType;
  if (kept === null || type === undefined || !isPictureType(type)) {
    await kept?.body.cancel();
    return notFound();
  }
  // `nosniff` and a policy that runs nothing come with every answer on
  // this path (http/security-headers.ts).
  return new Response(kept.body, {
    headers: {
      "content-type": type,
      "content-length": String(kept.size),
      "cache-control": "private, max-age=31536000, immutable",
    },
  });
};
