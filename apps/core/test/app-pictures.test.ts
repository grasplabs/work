import {
  appPictureMaxBytes,
  appPictureMaxPixels,
  appPicturePath,
} from "@grasp-os/shared/apps";
import type { AppId } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { setDraftPicture } from "../src/app-pictures.ts";
import { outlook, racingDb, requestGranted } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import { notesApp, notesFiles } from "./preview-drafts.ts";
import { chatWithDraft } from "./previews.ts";
import {
  auditedDuring,
  openRpc,
  outcome,
  routed,
  signedIn,
  signedInApi,
  staffPerson,
  unique,
} from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

// A picture of each App, for the Apps overview's cards (app-pictures.ts):
// a builder's browser takes it of the draft's build as it is now, from the
// build's declared contracts alone (`apps.preview.capture`), and publishing
// that build moves it to its version. From its threat model: someone who
// may not change the App sets one (a builder of another App, a user of it,
// Grasp staff); one is set for a build the draft has moved past; a file a
// browser would run (HTML or an SVG posing as a PNG), one too large, with
// no pixels or cut short, is kept; anyone who may not open the App (a
// member without a role in it, a builder of another App, staff, nobody
// signed in, someone whose share was taken away or who can't read what the
// App read), a user of it for the draft's, or anyone at all once it is
// removed, reads it; a set refused as it is written, or two at once, leave
// the row, the audit and the bytes served disagreeing; publishing moves a
// picture of another revision; a set goes unrecorded. A guest reading it
// is in guest-role.test.ts, with every other route; its removal with its
// App in app-removal.test.ts.

const idp = mockIdp();

/** Signing people in and publishing can be slow on CI. */
const slow = { timeout: 60_000 };

type Person = Awaited<ReturnType<typeof signedInApi>>;

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

const fromBase64 = (text: string): Uint8Array =>
  Uint8Array.from(atob(text), (char) => char.codePointAt(0) ?? 0);

/** A real PNG, 8 by 8 pixels, from Pillow (organization-logo.test.ts). */
const realPng = fromBase64(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAGUlEQVR42mNkYGhQYGDARCwMCgxYweCUAABobwJednxjlwAAAABJRU5ErkJggg=="
);

/** A real lossless WebP, 1 by 1 pixel. */
const realWebp = fromBase64("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==");

const be32 = (value: number): number[] => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value);
  return [...out];
};

/**
 * A PNG's signature and IHDR, `width` by `height`, and its IEND, `size`
 * bytes in all.
 */
const png = ({ width = 64, height = 64, size = 88 } = {}): Uint8Array => {
  const bytes = new Uint8Array(size).fill(1);
  bytes.set([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...be32(13),
    ...utf8("IHDR"),
    ...be32(width),
    ...be32(height),
  ]);
  bytes.set([...be32(0), ...utf8("IEND"), 0xae, 0x42, 0x60, 0x82], size - 12);
  return bytes;
};

/** A real JPEG, 3 by 2 pixels, from Pillow. */
const jpeg = fromBase64(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAACAAMDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDHooorhPqD/9k="
);

/** `realPng` as an animated PNG: an acTL chunk (one frame) after its IHDR. */
const animatedPng = new Uint8Array([
  ...realPng.subarray(0, 33),
  ...be32(8),
  ...utf8("acTL"),
  ...be32(1),
  ...be32(0),
  ...be32(0),
  ...realPng.subarray(33),
]);

/** An extended WebP, 2 by 2 pixels, whose VP8X chunk sets the animation flag. */
const animatedWebp = new Uint8Array([
  ...utf8("RIFF"),
  22,
  0,
  0,
  0,
  ...utf8("WEBPVP8X"),
  10,
  0,
  0,
  0,
  0x02,
  0,
  0,
  0,
  1,
  0,
  0,
  1,
  0,
  0,
]);

/** A GIF's header and logical screen, 2 by 1 pixels. */
const gif = new Uint8Array([...utf8("GIF89a"), 2, 0, 1, 0, 0, 0, 0, 0x3b]);

/** What `cookie` reads at `path`: its status and headers, and its bytes. */
const served = async (path: string, cookie?: string) => {
  const response = await routed(
    path,
    cookie === undefined ? {} : { headers: { cookie } }
  );
  const { status, headers } = response;
  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    status,
    type: status === 200 ? headers.get("content-type") : undefined,
    cache: status === 200 ? headers.get("cache-control") : undefined,
    nosniff: headers.get("x-content-type-options"),
    policy: headers.get("content-security-policy"),
    bytes: status === 200 ? [...bytes] : undefined,
  };
};

/** What every answer on a picture's path carries, with `status`. */
const guardedAnswer = (status: number) => ({
  status,
  type: undefined,
  cache: undefined,
  nosniff: "nosniff",
  policy: "default-src 'none'; sandbox",
  bytes: undefined,
});

/** An answer of `bytes`, a picture of `type`. */
const pictureAnswer = (type: string, bytes: Uint8Array) => ({
  status: 200,
  type,
  cache: "private, no-store",
  nosniff: "nosniff",
  policy: "default-src 'none'; sandbox",
  bytes: [...bytes],
});

/** Grasp staff, signed in, and their API. */
const staffApi = async () => {
  const session = await signedIn(idp, "grasp-staff", staffPerson());
  const { core } = await openRpc(session);
  return { session, api: core.authenticate() };
};

/**
 * A builder's Notes App, its first version live and shared with `user` to
 * use, and its draft changed and built: the revision its build is of.
 */
const draftedApp = async (
  builder: Person,
  user?: Person
): Promise<{ app: AppId; revision: number }> => {
  const app = await notesApp(builder);
  if (user !== undefined) {
    await builder.api.apps.members.add(app, {
      type: "person",
      id: user.userId,
      role: "user",
    });
  }
  const { revision } = await chatWithDraft(builder, app, {
    "server/notes.ts": notesFiles("drafted").files["server/notes.ts"] ?? "",
  });
  return { app, revision };
};

/** Publishes `app`'s draft at `revision`, as `builder`: its version. */
const publishAt = async (
  builder: Person,
  app: AppId,
  revision: number
): Promise<number> => {
  const { version } = await builder.api.drafts.publish(
    { kind: "app", id: app },
    revision
  );
  return version;
};

/** The objects kept for the pictures of App `app`. */
const keptPictures = async (app: string): Promise<number> => {
  const listed = await env.FILES.list({ prefix: `apps/${app}/pictures/` });
  return listed.objects.length;
};

/**
 * Core's environment, with `first` run just before the batch that names a
 * set's picture lands: another writer getting there first.
 */
const racing = (first: () => Promise<unknown>): Env => ({
  ...env,
  DB: racingDb(first, /"apps" set "draft_picture"/u),
});

/** A personal connection of `owner`'s, such as their mailbox. */
const mailboxOf = async (owner: Person): Promise<string> => {
  const id = `connection-mailbox-${unique()}`;
  const now = Date.now();
  await connectDb()
    .prepare(
      "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, created_at, updated_at) VALUES (?, 'microsoft', 'personal', ?, 'active', 'native', 'microsoft-365', ?, ?)"
    )
    .bind(id, owner.userId, now, now)
    .run();
  return id;
};

/** The picture the Apps overview shows `person` for App `app`. */
const overviewPicture = async (
  person: Person,
  app: string
): Promise<string | null | undefined> => {
  const listed = await person.api.apps.overview();
  return listed.find((overview) => overview.app.id === app)?.picture;
};

describe("an App's picture", slow, () => {
  it("is taken of the draft's newest build, whose public queries' declared answers come with it, for whoever may change the App alone", async () => {
    const [owner, otherBuilder, user] = await Promise.all([
      signedInApi(idp, "builder"),
      signedInApi(idp, "builder"),
      signedInApi(idp, "user"),
    ]);
    const staff = await staffApi();
    const { app, revision } = await draftedApp(owner, user);
    const capture = await owner.api.apps.preview.capture(app);
    const opened = await owner.api.apps.preview.open(app);

    expect({
      at: [capture.revision, capture.artifact],
      // Its queries alone, by the name a page calls them by: no mutation
      // or action, which the frame never answers.
      queries: Object.keys(capture.contracts).toSorted(),
      // What a page reads `notes.titles` as: a list of its titles.
      titles: z
        .object({ kind: z.string(), item: z.object({ kind: z.string() }) })
        .parse(capture.contracts["notes.titles"]),
      otherBuilder: await outcome(otherBuilder.api.apps.preview.capture(app)),
      user: await outcome(user.api.apps.preview.capture(app)),
      staff: await outcome(staff.api.apps.preview.capture(app)),
    }).toStrictEqual({
      at: [revision, opened.artifact],
      queries: [
        "notes.alsoBroken",
        "notes.broken",
        "notes.chatty",
        "notes.list",
        "notes.oddly",
        "notes.patient",
        "notes.sly",
        "notes.titles",
      ],
      titles: { kind: "array", item: { kind: "string" } },
      otherBuilder: "app.not_found",
      user: "role.forbidden",
      staff: "role.forbidden",
    });
  });

  it("is set only by whoever may change the App, of its draft's newest build, as a PNG, JPEG or WebP within the limits", async () => {
    const [owner, otherBuilder, user] = await Promise.all([
      signedInApi(idp, "builder"),
      signedInApi(idp, "builder"),
      signedInApi(idp, "user"),
    ]);
    const staff = await staffApi();
    const { app, revision } = await draftedApp(owner, user);
    const set = async (by: Person["api"], at: number, image: Uint8Array) =>
      await outcome(by.apps.setDraftPicture(app, at, image));

    expect({
      otherBuilder: await set(otherBuilder.api, revision, realPng),
      user: await set(user.api, revision, realPng),
      staff: await set(staff.api, revision, realPng),
      // A build the draft moved past, and one it never had.
      earlier: await set(owner.api, revision - 1, realPng),
      later: await set(owner.api, revision + 1, realPng),
      htmlAsPng: await set(
        owner.api,
        revision,
        utf8("<html><script>alert(document.cookie)</script></html>")
      ),
      svgAsPng: await set(
        owner.api,
        revision,
        utf8(
          '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
        )
      ),
      gif: await set(owner.api, revision, gif),
      oversized: await set(
        owner.api,
        revision,
        png({ size: appPictureMaxBytes + 1 })
      ),
      tooWide: await set(
        owner.api,
        revision,
        png({ width: appPictureMaxPixels + 1, height: 10 })
      ),
      noPixels: await set(owner.api, revision, png({ height: 0 })),
      // Its header, then an upload cut short.
      cutShort: await set(owner.api, revision, realPng.subarray(0, 40)),
      // A card's picture stands still.
      animatedPng: await set(owner.api, revision, animatedPng),
      animatedWebp: await set(owner.api, revision, animatedWebp),
      // Nothing refused was kept.
      overview: await overviewPicture(owner, app),
      read: await served(appPicturePath(app, "draft"), owner.session),
      jpeg: await set(owner.api, revision, jpeg),
      // At the limits, it is taken.
      atLimits: await set(
        owner.api,
        revision,
        png({
          width: appPictureMaxPixels,
          height: appPictureMaxPixels,
          size: appPictureMaxBytes,
        })
      ),
    }).toStrictEqual({
      otherBuilder: "app.not_found",
      user: "role.forbidden",
      staff: "role.forbidden",
      earlier: "app.preview_outdated",
      later: "app.preview_outdated",
      htmlAsPng: "app.picture_invalid",
      svgAsPng: "app.picture_invalid",
      gif: "app.picture_invalid",
      oversized: "app.picture_invalid",
      tooWide: "app.picture_invalid",
      noPixels: "app.picture_invalid",
      cutShort: "app.picture_invalid",
      animatedPng: "app.picture_invalid",
      animatedWebp: "app.picture_invalid",
      overview: null,
      read: guardedAnswer(404),
      jpeg: "ok",
      atLimits: "ok",
    });
  });

  it("is the draft's for its builders alone, replaced when set again, each time audited", async () => {
    const [owner, otherBuilder, user, outsider] = await Promise.all([
      signedInApi(idp, "builder"),
      signedInApi(idp, "builder"),
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const staff = await staffApi();
    const { app, revision } = await draftedApp(owner, user);
    await notesApp(otherBuilder);
    const path = appPicturePath(app, "draft");

    let paths: string[] = [];
    const events = await auditedDuring(async () => {
      paths = [
        await owner.api.apps.setDraftPicture(app, revision, realPng),
        await owner.api.apps.setDraftPicture(app, revision, realWebp),
      ];
    });

    expect({
      paths,
      // Its revision, type and size: never its bytes.
      audited: events
        .filter(({ action }) => action === "app.draft.picture_set")
        .map(({ target, detail }) => [
          target?.id,
          detail.revision,
          detail.type,
          detail.bytes,
        ]),
      owner: await served(path, owner.session),
      ownersCard: await overviewPicture(owner, app),
      // A user of the App sees its live version's, which has none.
      user: await served(path, user.session),
      usersCard: await overviewPicture(user, app),
      // No role in it: as for an App that isn't there.
      outsider: await served(path, outsider.session),
      otherBuilder: await served(path, otherBuilder.session),
      staff: await served(path, staff.session),
      nobody: await served(path),
      // The replaced one went.
      kept: await keptPictures(app),
    }).toStrictEqual({
      paths: [path, path],
      audited: [
        [app, revision, "image/png", realPng.byteLength],
        [app, revision, "image/webp", realWebp.byteLength],
      ],
      owner: pictureAnswer("image/webp", realWebp),
      ownersCard: path,
      user: guardedAnswer(404),
      usersCard: null,
      outsider: guardedAnswer(404),
      otherBuilder: guardedAnswer(404),
      staff: guardedAnswer(401),
      nobody: guardedAnswer(401),
      kept: 1,
    });
  });

  it("moves to the version its revision is published as, the card everyone the App is shared with sees; one of another revision stays with the draft", async () => {
    const [owner, user] = await Promise.all([
      signedInApi(idp, "builder"),
      signedInApi(idp, "user"),
    ]);
    const { app, revision } = await draftedApp(owner, user);
    await owner.api.apps.setDraftPicture(app, revision, realPng);
    const version = await publishAt(owner, app, revision);
    const published = {
      usersCard: await overviewPicture(user, app),
      ownersCard: await overviewPicture(owner, app),
      read: await served(appPicturePath(app, version), user.session),
      // Moved, not copied: the draft has none until its next build's.
      draft: await served(appPicturePath(app, "draft"), owner.session),
      kept: await keptPictures(app),
    };
    // A picture of a build the draft then moved past.
    const { app: other, revision: pictured } = await draftedApp(owner, user);
    await owner.api.apps.setDraftPicture(other, pictured, realWebp);
    const { revision: later } = await chatWithDraft(owner, other, {
      "src/routes/index.tsx":
        notesFiles("later").files["src/routes/index.tsx"] ?? "",
    });
    const otherVersion = await publishAt(owner, other, later);

    expect({
      published,
      otherRevision: {
        usersCard: await overviewPicture(user, other),
        read: await served(appPicturePath(other, otherVersion), user.session),
        ownersCard: await overviewPicture(owner, other),
      },
    }).toStrictEqual({
      published: {
        usersCard: appPicturePath(app, version),
        ownersCard: appPicturePath(app, version),
        read: pictureAnswer("image/png", realPng),
        draft: guardedAnswer(404),
        kept: 1,
      },
      otherRevision: {
        usersCard: null,
        read: guardedAnswer(404),
        ownersCard: appPicturePath(other, "draft"),
      },
    });
  });

  it("goes on being served only to whoever may open the App: not once a share is taken away, the App is archived for its users, or removed, nor to someone who can't read what it read", async () => {
    const [owner, user, colleague, admin] = await Promise.all([
      signedInApi(idp, "builder"),
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
      signedInApi(idp, "admin"),
    ]);
    const { app, revision } = await draftedApp(owner, user);
    await owner.api.apps.members.add(app, {
      type: "person",
      id: colleague.userId,
      role: "user",
    });
    await owner.api.apps.setDraftPicture(app, revision, realPng);
    const version = await publishAt(owner, app, revision);
    const path = appPicturePath(app, version);
    const shown = pictureAnswer("image/png", realPng);
    const before = await served(path, user.session);
    await owner.api.apps.members.remove(app, {
      type: "person",
      id: user.userId,
    });
    const unshared = await served(path, user.session);
    await owner.api.apps.members.add(app, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    await owner.api.apps.archive(app);
    const archived = {
      set: await outcome(
        owner.api.apps.setDraftPicture(app, revision, realWebp)
      ),
      user: await served(path, user.session),
      // Its builders still see it, as they see the App on the overview.
      owner: await served(path, owner.session),
    };
    await owner.api.apps.restore(app);
    // The App reads the owner's mailbox, which the colleague can't.
    await requestGranted(idp, owner, {
      ...outlook(app, `MAIL_${unique().toUpperCase()}`),
      object: { type: "connection", connectionId: await mailboxOf(owner) },
    });
    const unreadable = {
      get: await outcome(colleague.api.apps.get(app)),
      read: await served(path, colleague.session),
      overview: await overviewPicture(colleague, app),
      owners: await overviewPicture(owner, app),
    };
    await owner.api.apps.archive(app);
    await owner.api.apps.remove(app);
    const removed = {
      owner: await served(path, owner.session),
      admin: await served(path, admin.session),
    };

    expect({ before, unreadable, unshared, archived, removed }).toStrictEqual({
      before: shown,
      unreadable: {
        get: "app.unreadable",
        read: guardedAnswer(404),
        overview: null,
        owners: path,
      },
      unshared: guardedAnswer(404),
      archived: {
        set: "app.archived",
        user: guardedAnswer(404),
        owner: shown,
      },
      removed: { owner: guardedAnswer(404), admin: guardedAnswer(404) },
    });
  });

  it("is left as it was when a set is refused between its check and its write", async () => {
    const [owner, builder] = await Promise.all([
      signedInApi(idp, "builder"),
      signedInApi(idp, "builder"),
    ]);
    const { app, revision } = await draftedApp(owner);
    await owner.api.apps.members.add(app, {
      type: "person",
      id: builder.userId,
      role: "builder",
    });
    await builder.api.apps.setDraftPicture(app, revision, realPng);
    const by = await builder.api.whoami();

    let refused = "";
    const events = await auditedDuring(async () => {
      refused = await outcome(
        setDraftPicture(
          // Their share taken away after the call let them in.
          racing(async () => {
            await owner.api.apps.members.remove(app, {
              type: "person",
              id: builder.userId,
            });
          }),
          by,
          app,
          revision,
          realWebp
        )
      );
    });

    expect({
      refused,
      audited: events.filter(({ action }) => action === "app.draft.picture_set")
        .length,
      served: await served(appPicturePath(app, "draft"), owner.session),
      // Its own object went; the one the row names stayed.
      kept: await keptPictures(app),
    }).toStrictEqual({
      refused: "app.not_found",
      audited: 0,
      served: pictureAnswer("image/png", realPng),
      kept: 1,
    });
  });

  it("is the last set's to commit when two land at once: the row, the audit and the bytes served agree", async () => {
    const owner = await signedInApi(idp, "builder");
    const { app, revision } = await draftedApp(owner);
    await owner.api.apps.setDraftPicture(app, revision, realPng);
    const by = await owner.api.whoami();

    const events = await auditedDuring(async () => {
      // The WebP is put first; the JPEG is put and committed before the
      // WebP's write lands.
      await setDraftPicture(
        racing(
          async () => await owner.api.apps.setDraftPicture(app, revision, jpeg)
        ),
        by,
        app,
        revision,
        realWebp
      );
    });
    const named = await env.DB.prepare(
      "SELECT draft_picture FROM apps WHERE id = ?"
    )
      .bind(app)
      .first<string>("draft_picture");
    const sets = events.filter(
      ({ action }) => action === "app.draft.picture_set"
    );

    expect({
      audited: sets.map(({ detail }) => detail.type),
      lastNamesTheRow: sets.at(-1)?.detail.picture === named,
      served: await served(appPicturePath(app, "draft"), owner.session),
      // Every replaced picture went.
      kept: await keptPictures(app),
    }).toStrictEqual({
      audited: ["image/jpeg", "image/webp"],
      lastNamesTheRow: true,
      served: pictureAnswer("image/webp", realWebp),
      kept: 1,
    });
  });
});
