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
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, eq, isNull, lte, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import {
  appFor,
  appKind,
  changeEntry,
  pictureKey,
  picturesPrefix,
  stillEditableSql,
} from "./apps.ts";
import { auditedBatch, outboxedIfChanged } from "./audit-outbox.ts";
import { identify } from "./auth/identity.ts";
import { apps, appVersions } from "./db/core/schema.ts";
import { appPreview } from "./durable-objects.ts";
import { errorResponse } from "./errors.ts";
import {
  imageAnimated,
  imageEnded,
  imageHeaderOf,
} from "./files/image-header.ts";
import { routeMember } from "./staff-audit.ts";

// A picture of each App, for the Apps overview's cards: a builder's
// browser takes it of the draft's build as it is now, in a frame of its own
// that core hands no lease and whose reads the browser answers itself, from
// records it makes up from the build's declared contracts alone
// (`AppPreviewApi.capture`), and hands core its bytes (`setDraftPicture`).
// It shows the App's code over made-up records: never any data. Core
// renders nothing, and can't tell such a picture from any image a builder
// hands it: the trust it puts in builders, who write the code everyone who
// opens the App runs. Each set is an object of its own in the files bucket
// (EU), under a new ID (apps.ts, `pictureKey`), with the type its bytes
// told; the App's row names its draft's (`apps.draft_picture`), and
// publishing the revision it is of moves it to that version
// (`app_versions.picture`, app-drafted.ts). Only a picture a row names is
// ever served.
//
// How it can go wrong, and what stops it:
// - Someone who may not change the App sets one: a builder of another
//   App, a user of this one, a guest (whom `/rpc` answers as nobody here),
//   Grasp staff (refused on every App call, session-check.ts). Only whoever
//   publishing lets in (`appKind.editable`, as publish.ts asks), and the
//   write lands only while that still holds and the App isn't archived
//   (`stillEditableSql`). Its bytes are their own object, served only once
//   that write named it: a set refused between the check and the write
//   changes nothing anyone sees.
// - A picture of a draft as it no longer is: it is taken only of the
//   build of the draft's newest revision that passed, checked as it is
//   set, and a set of an earlier revision than the one kept never replaces
//   it, in the write itself.
// - Two sets at once: each puts its own object, and the row ends naming
//   the one whose write committed last, which the last audit event names
//   too. Each deletes, once its write committed, the object the row named
//   just before it, read in the same batch; a refused or failed set
//   deletes only its own.
// - A file a browser would run: an SVG, HTML named .png. Only PNG, JPEG
//   and WebP are taken, told by their header; the call takes bytes alone.
//   It is served only as the type found then, kept with the bytes, with
//   `nosniff` and a policy that runs and loads nothing
//   (security-headers.ts), so a polyglot runs nowhere either.
// - One large enough to hurt, or broken: refused past 2 MB, past 4000
//   pixels a side, with no pixels, or cut short (`imageEnded`).
// - Someone who may not open the App reading it: the route serves a
//   version's only to a signed-in member who may open the App (`appFor`,
//   as `apps.get` asks), and the draft's only to one who builds it; anyone
//   else, or where there is none, is not found; the overview names each
//   only to them (apps.ts, `listAppOverviews`). Guests and staff are
//   nobody to it (`routeMember`), staff's asking audited. The browser keeps
//   no copy: access taken away applies at once.
// - It outliving its App: removing the App deletes every picture under it
//   (app-removal.ts). A replaced draft picture's object goes once the
//   write that replaced it committed; should that delete fail, it is left,
//   named by nothing and served to nobody, until the App is removed. An
//   older version keeps the picture it moved to it.
// - Going unrecorded: each set is one audit event, with the revision, the
//   picture's ID, type and size, in the batch that names it.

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

/** A draft's revision, as a call names it. */
const revisionSchema = z.number().int().nonnegative();

/**
 * Keeps `image` as the picture of the draft of the App `input` names, at
 * `revisionInput`, its build as it is now, for `by`, who may change the
 * App, in place of any it had, audited: where it is read
 * (`appPicturePath`).
 */
export const setDraftPicture = async (
  env: Env,
  by: Identity,
  input: unknown,
  revisionInput: unknown,
  image: unknown
): Promise<string> => {
  // Whoever publishing lets in, as publish.ts asks.
  const app = appIdSchema.parse(await appKind.editable(env, by, input));
  const revision = revisionSchema.parse(revisionInput);
  const { bytes, type } = checkedPicture(image);
  const { result, state } = await appPreview(env, app).opened();
  if (state !== "current" || result.revision !== revision) {
    throw appErrors.create("app.preview_outdated");
  }
  const picture = crypto.randomUUID();
  const key = pictureKey(app, picture);
  await env.FILES.put(key, bytes, { httpMetadata: { contentType: type } });
  const db = drizzle(env.DB);
  let before: { picture: string | null }[];
  let changed: { id: string }[];
  try {
    [before, changed] = await auditedBatch(env, db, [
      // The picture it replaces, read in the batch that replaces it.
      db
        .select({ picture: apps.draftPicture })
        .from(apps)
        .where(eq(apps.id, app)),
      db
        .update(apps)
        .set({ draftPicture: picture, draftPictureRevision: revision })
        .where(
          and(
            eq(apps.id, app),
            or(
              isNull(apps.draftPictureRevision),
              lte(apps.draftPictureRevision, revision)
            ),
            stillEditableSql(app, by)
          )
        )
        .returning({ id: apps.id }),
      outboxedIfChanged(
        db,
        changeEntry(by, "app.draft.picture_set", app, {
          revision,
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
    await appKind.editable(env, by, app);
    throw appErrors.create("app.preview_outdated");
  }
  const replaced = before[0]?.picture;
  if (replaced !== null && replaced !== undefined) {
    await forget(env, pictureKey(app, replaced));
  }
  return appPicturePath(app, "draft");
};

/**
 * Deletes every picture of App `app`'s versions, as its removal does
 * (app-removal.ts).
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

/** `/api/app-pictures/<app>/<version>`: a picture of an App version, or of its draft. */
const picturePattern = new RegExp(
  `^${appPicturesPrefix}(?<app>[^/]+)/(?<version>[1-9]\\d{0,8}|draft)$`,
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
 * Whether `person` may open App `app` (`appFor`, as `apps.get` asks), or,
 * for its draft's picture, builds it: false for one it isn't there for,
 * whatever the reason.
 */
const mayRead = async (
  env: Env,
  person: Identity,
  app: string,
  role: "user" | "builder"
): Promise<boolean> => {
  try {
    await appFor(env, person, app, role);
    return true;
  } catch (error) {
    if (isExpectedError(error)) {
      return false;
    }
    throw error;
  }
};

/** The picture App `id`'s row names for `version`, or its draft's. */
const namedPicture = async (
  env: Env,
  id: AppId,
  version: number | "draft"
): Promise<string | null | undefined> => {
  const db = drizzle(env.DB);
  if (version === "draft") {
    const row = await db
      .select({ picture: apps.draftPicture })
      .from(apps)
      .where(eq(apps.id, id))
      .get();
    return row?.picture;
  }
  const row = await db
    .select({ picture: appVersions.picture })
    .from(appVersions)
    .where(and(eq(appVersions.appId, id), eq(appVersions.version, version)))
    .get();
  return row?.picture;
};

/**
 * The picture of an App version, to a signed-in member who may open the
 * App, or of its draft, to one who builds it, as the type core found,
 * never kept by the browser. Anyone not signed in is told to; anyone
 * else, and where there is none, is not found. Undefined for any other
 * path.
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
  const version = match.version === "draft" ? "draft" : Number(match.version);
  if (request.method !== "GET" || app === undefined) {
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
  if (
    !(await mayRead(env, person, app, version === "draft" ? "builder" : "user"))
  ) {
    return notFound();
  }
  const id = appIdSchema.parse(app);
  const picture = await namedPicture(env, id, version);
  // The one the row names now, never another set's.
  const kept =
    picture === null || picture === undefined
      ? null
      : await env.FILES.get(pictureKey(id, picture));
  // Its type as it was found, kept with these very bytes.
  const type = kept?.httpMetadata?.contentType;
  if (kept === null || type === undefined || !isPictureType(type)) {
    await kept?.body.cancel();
    return notFound();
  }
  // `nosniff` and a policy that runs nothing come with every answer on
  // this path (security-headers.ts).
  return new Response(kept.body, {
    headers: {
      "content-type": type,
      "content-length": String(kept.size),
      "cache-control": "private, no-store",
    },
  });
};
