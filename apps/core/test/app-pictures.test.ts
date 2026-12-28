import { appPictureMaxBytes, appPictureMaxPixels } from "@grasp-os/shared/apps";
import { appIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { picturePrompt, validSamples } from "../src/apps/picture-samples.ts";
import { setPicture } from "../src/apps/pictures.ts";
import { loadRelease } from "../src/apps/versions/releases.ts";
import { appVersions, modelUsage } from "../src/db/core/schema.ts";
import { says } from "./agent-chat.ts";
import {
  commitApp,
  outlook,
  published,
  racingDb,
  requestGranted,
} from "./apps.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
import { notesApp } from "./preview-drafts.ts";
import {
  auditedDuring,
  openRpc,
  outcome,
  routed,
  signedInApi,
  unique,
} from "./sign-in.ts";
import { connectDb, connectionOwnerOutage } from "./test-env.ts";

// A picture of each App's published version, for the Apps overview's
// cards, taken once (apps/pictures.ts): a builder's browser draws the
// version's own build over made-up answers of the queries its page read,
// which core has the small model write from what each declares it
// returns (apps/picture-samples.ts), the model a stand-in here. From its
// threat model: data reaching the prompt; a model's answer that doesn't
// fit; one picture replacing another, or two at once; cost past the
// version's bound; someone who may not publish the App asking or setting;
// a version that isn't the App's current one; a file a browser would
// run; anyone who may not open the App reading it.
//
// What follows is the earlier note on the threat model of serving it:
// (apps/pictures.ts). From its threat model: someone who may not publish
// the App sets one (a builder of another App, a user of it);
// one is set for a version not published, or for another App's version; a
// file a browser would run (HTML or an SVG posing as a PNG), one too
// large, with no pixels or cut short, is kept; anyone who may not open the
// App (a member without a role in it, a builder of another App,
// nobody signed in, someone whose share was taken away or who can't read
// what the App read), or anyone at all once it is removed, reads it; a set
// refused as it is written, or two at once, leave the row, the audit and
// the bytes served disagreeing; the overview shows an older version's
// picture for the current one; a set goes unrecorded. A guest reading it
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
const served = async (path: string, cookie?: string, coreEnv: Env = env) => {
  const response = await routed(
    path,
    cookie === undefined ? {} : { headers: { cookie } },
    coreEnv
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
  cache: "private, max-age=31536000, immutable",
  nosniff: "nosniff",
  policy: "default-src 'none'; sandbox",
  bytes: [...bytes],
});

/** A builder's App, shared with `user` to use, its first version live. */
const liveApp = async (builder: Person, user?: Person): Promise<string> => {
  const { id } = await builder.api.apps.create({ name: "Invoices" });
  if (user !== undefined) {
    await builder.api.apps.members.add(id, {
      type: "person",
      id: user.userId,
      role: "user",
    });
  }
  await published(id);
  return id;
};

/** The objects kept for the pictures of App `app`'s versions. */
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
  DB: racingDb(first, /"app_versions" set "picture"/u),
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
  person: Pick<Person, "api">,
  app: string
): Promise<string | null | undefined> => {
  const listed = await person.api.apps.overview();
  return listed.find((overview) => overview.app.id === app)?.picture;
};

/** What a picture's samples are written for: the queries the page read. */
const queriesRead = [
  "notes.titles",
  "notes.list",
  "notes.create",
  "notes.gone",
];

/** An empty last page of notes, as the model may write it: split where only core may say. */
const lastPage = { items: [], hasMore: false, nextCursor: null };

/** Twelve titles: more than a card shows. */
const titles = Array.from(
  { length: 12 },
  (_, at) => `Notitie ${String(at + 1)}`
);

/** The model's answer for them: a list too long, and a page split. */
const written = says(
  JSON.stringify({
    "notes.titles": titles,
    "notes.list": { ...lastPage, splitCursor: "Teamuitje" },
    "notes.create": "a mutation, never asked",
  })
);

/** The model's requests for picture samples, as the fake provider got them. */
const promptsOf = (provider: Awaited<ReturnType<typeof fakeProvider>>) =>
  provider.requests.map(({ body }) => JSON.stringify(body));

describe("an App's card picture", slow, () => {
  it("is taken once of its published version: its page's reads answered by one model call, from their declared shapes and the App's name and description alone", async () => {
    const [owner, user] = await Promise.all([
      signedInApi(idp, "builder"),
      signedInApi(idp, "user"),
    ]);
    const app = await notesApp(owner);
    await owner.api.apps.members.add(app, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    const provider = await fakeProvider(written);
    const capture = await owner.api.apps.preview.capture(app);
    let samples: Record<string, unknown> | null = null;
    const events = await auditedDuring(async () => {
      samples = await owner.api.apps.preview.pictureSamples(
        app,
        1,
        queriesRead,
        "nl"
      );
    });
    // What the model was told: what the version's sealed manifest declares
    // of the queries the page read, and the App's name and description.
    const release = await loadRelease(env, appIdSchema.parse(app), 1);
    const declared = (name: string) => {
      const returns = release.app.functions[name]?.returns;
      if (returns === undefined || returns === null) {
        throw new Error(`${name} declares nothing`);
      }
      return returns;
    };
    const { name, description } = await owner.api.apps.get(app);
    const shapes = {
      "notes.titles": declared("notes.titles"),
      "notes.list": declared("notes.list"),
    };
    const prompt = picturePrompt({ name, description }, "nl", shapes);
    const unfit = validSamples(shapes, {
      "notes.titles": ["Kwartaalcijfers", 7],
      "notes.list": "not a page",
    });
    const path = await owner.api.apps.setPicture(app, 1, realPng);
    const spent = await drizzle(env.DB)
      .select({ person: modelUsage.personId, purpose: modelUsage.purpose })
      .from(modelUsage)
      .where(and(eq(modelUsage.purpose, "app.picture")))
      .all();

    expect({
      capture: capture === null ? null : capture.version,
      samples,
      unfit,
      calls: provider.requests.length,
      prompted: promptsOf(provider).every((sent) =>
        sent.includes(JSON.stringify(prompt).slice(1, -1))
      ),
      audited: events
        .filter(({ action }) => action === "model.call")
        .map(({ detail }) => [detail.purpose, detail.platform, detail.app]),
      spent: spent.filter(({ person }) => person === owner.userId).length,
      // Taken: nothing more to take, and no call more.
      again: await owner.api.apps.preview.capture(app),
      samplesAgain: await owner.api.apps.preview.pictureSamples(
        app,
        1,
        queriesRead,
        "nl"
      ),
      callsAfter: provider.requests.length,
      usersCard: await overviewPicture(user, app),
      read: await served(path, user.session),
    }).toStrictEqual({
      capture: 1,
      // Lists cut to ten, and a page never split (a list would read
      // again); the mutation and the query the version hasn't, nothing.
      samples: { "notes.titles": titles.slice(0, 10), "notes.list": lastPage },
      // An answer that doesn't fit its shape answers nothing.
      unfit: { "notes.titles": null, "notes.list": null },
      calls: 1,
      prompted: true,
      audited: [["app.picture", "app_picture", app]],
      spent: 1,
      again: null,
      samplesAgain: null,
      callsAfter: 1,
      usersCard: path,
      read: pictureAnswer("image/png", realPng),
    });
  });

  it("is one picture when two builders take it at once", async () => {
    const [owner, builder] = await Promise.all([
      signedInApi(idp, "builder"),
      signedInApi(idp, "builder"),
    ]);
    const app = await liveApp(owner);
    await owner.api.apps.members.add(app, {
      type: "person",
      id: builder.userId,
      role: "builder",
    });
    const both = await Promise.all([
      outcome(owner.api.apps.setPicture(app, 1, realPng)),
      outcome(builder.api.apps.setPicture(app, 1, realWebp)),
    ]);

    expect({
      kept: both.filter((one) => one === "ok").length,
      refused: both.filter((one) => one === "app.conflict").length,
      objects: await keptPictures(app),
    }).toStrictEqual({ kept: 1, refused: 1, objects: 1 });
  });

  it("asks the model once for each call, within an output limit, and an answer that isn't JSON writes nothing", async () => {
    const owner = await signedInApi(idp, "builder");
    const app = await notesApp(owner);
    const provider = await fakeProvider(
      says("not JSON at all"),
      says(JSON.stringify({ "notes.titles": ["Asked again"] }))
    );
    await owner.api.apps.preview.capture(app);

    const samples = await owner.api.apps.preview.pictureSamples(
      app,
      1,
      queriesRead,
      "en"
    );

    expect({
      samples,
      requests: provider.requests.length,
      limit: /"max(?:_completion)?_tokens":(?<limit>\d+)/u.exec(
        JSON.stringify(provider.requests[0]?.body)
      )?.groups?.limit,
    }).toStrictEqual({ samples: null, requests: 1, limit: "4096" });
  });

  it("gets three captures of its version, each with at most two model calls, then none until the next version", async () => {
    const owner = await signedInApi(idp, "builder");
    const app = await notesApp(owner);
    // A provider with no answer: each call fails.
    const provider = await fakeProvider();
    const ask = async () =>
      await owner.api.apps.preview.pictureSamples(app, 1, queriesRead, "en");
    const beforeCapture = await ask();
    const captures = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one capture after the other
      const capture = await owner.api.apps.preview.capture(app);
      // oxlint-disable-next-line no-await-in-loop -- one call after the other
      const samples = [await ask(), await ask(), await ask()];
      captures.push({ version: capture?.version, samples });
    }
    const given = {
      beforeCapture,
      captures,
      calls: provider.requests.length,
      fourth: await owner.api.apps.preview.capture(app),
      samples: await ask(),
    };
    await commitApp(owner.api, app, { "README.md": "Two.\n" });
    await published(app);

    const next = await owner.api.apps.preview.capture(app);

    const failed = { version: 1, samples: [null, null, null] };
    expect({ given, next: next?.version }).toStrictEqual({
      given: {
        beforeCapture: null,
        captures: [failed, failed, failed],
        calls: 6,
        fourth: null,
        samples: null,
      },
      next: 2,
    });
  });

  it("is set only by whoever may publish the App, of its current published version, while it has none, as a PNG, JPEG or WebP within the limits", async () => {
    const [owner, otherBuilder, user] = await Promise.all([
      signedInApi(idp, "builder"),
      signedInApi(idp, "builder"),
      signedInApi(idp, "user"),
    ]);
    const app = await liveApp(owner, user);
    const set = async (by: Person["api"], version: number, image: Uint8Array) =>
      await outcome(by.apps.setPicture(app, version, image));
    const refusals = {
      otherBuilder: await set(otherBuilder.api, 1, realPng),
      user: await set(user.api, 1, realPng),
      usersCapture: await outcome(user.api.apps.preview.capture(app)),
      usersSamples: await outcome(
        user.api.apps.preview.pictureSamples(app, 1, queriesRead, "en")
      ),
      unknown: await set(owner.api, 99, realPng),
      htmlAsPng: await set(
        owner.api,
        1,
        utf8("<html><script>alert(document.cookie)</script></html>")
      ),
      svgAsPng: await set(
        owner.api,
        1,
        utf8(
          '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
        )
      ),
      gif: await set(owner.api, 1, gif),
      oversized: await set(owner.api, 1, png({ size: appPictureMaxBytes + 1 })),
      tooWide: await set(
        owner.api,
        1,
        png({ width: appPictureMaxPixels + 1, height: 10 })
      ),
      noPixels: await set(owner.api, 1, png({ height: 0 })),
      cutShort: await set(owner.api, 1, realPng.subarray(0, 40)),
      animatedPng: await set(owner.api, 1, animatedPng),
      animatedWebp: await set(owner.api, 1, animatedWebp),
      // Nothing refused was kept.
      overview: await overviewPicture(owner, app),
    };
    // A version committed and never published, then the next published:
    // the one before is no longer current.
    const { version: unpublished } = await commitApp(owner.api, app, {
      "README.md": "Two.\n",
    });
    const versions = {
      unpublished: await set(owner.api, unpublished, realPng),
    };
    await published(app);
    const current = {
      older: await set(owner.api, 1, realPng),
      atLimits: await set(
        owner.api,
        unpublished,
        png({
          width: appPictureMaxPixels,
          height: appPictureMaxPixels,
          size: appPictureMaxBytes,
        })
      ),
      // Kept once: never replaced.
      replaced: await set(owner.api, unpublished, jpeg),
    };

    expect({ refusals, versions, current }).toStrictEqual({
      refusals: {
        otherBuilder: "app.not_found",
        user: "role.forbidden",
        usersCapture: "role.forbidden",
        usersSamples: "role.forbidden",
        unknown: "app.version_not_found",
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
      },
      versions: { unpublished: "version.unpublished" },
      current: {
        older: "app.conflict",
        atLimits: "ok",
        replaced: "app.conflict",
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
    const app = await liveApp(owner, user);
    await owner.api.apps.members.add(app, {
      type: "person",
      id: colleague.userId,
      role: "user",
    });
    const path = await owner.api.apps.setPicture(app, 1, realPng);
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
      read: await served(path, colleague.session),
      overview: await overviewPicture(colleague, app),
      admin: await served(path, admin.session),
      adminOverview: await overviewPicture(admin, app),
      owners: await overviewPicture(owner, app),
    };
    // The owner can still manage the App while Connect is down. Neither
    // the overview nor a direct request can reveal its picture.
    const coreEnv = connectionOwnerOutage();
    const { core } = await openRpc(owner.session, { coreEnv });
    const api = core.authenticate();
    expect({
      details: await outcome(api.apps.get(app)),
      contents: await outcome(api.apps.contents(app)),
      picture: await overviewPicture({ api }, app),
      direct: await served(path, owner.session, coreEnv),
    }).toStrictEqual({
      details: "app.unreadable",
      contents: "app.unreadable",
      picture: null,
      direct: guardedAnswer(404),
    });
    await api.apps.archive(app);
    await owner.api.apps.delete(app);
    const removed = {
      owner: await served(path, owner.session),
      admin: await served(path, admin.session),
    };

    expect({ before, unreadable, unshared, archived, removed }).toStrictEqual({
      before: shown,
      unreadable: {
        read: guardedAnswer(404),
        overview: null,
        admin: guardedAnswer(404),
        adminOverview: null,
        owners: path,
      },
      unshared: guardedAnswer(404),
      archived: { user: guardedAnswer(404), owner: shown },
      removed: { owner: guardedAnswer(404), admin: guardedAnswer(404) },
    });
  });

  it("is read at a path that names it, so a browser keeps it: one taken again is at another, and the one before is not found", async () => {
    const [owner, user] = await Promise.all([
      signedInApi(idp, "builder"),
      signedInApi(idp, "user"),
    ]);
    const app = await liveApp(owner, user);
    const first = await owner.api.apps.setPicture(app, 1, realPng);
    // Cleared, as a migration once cleared every version's (0312), and
    // taken again.
    await drizzle(env.DB)
      .update(appVersions)
      .set({ picture: null })
      .where(eq(appVersions.appId, appIdSchema.parse(app)))
      .run();
    const second = await owner.api.apps.setPicture(app, 1, realWebp);

    expect({
      moved: second !== first,
      card: await overviewPicture(user, app),
      before: await served(first, user.session),
      now: await served(second, user.session),
    }).toStrictEqual({
      moved: true,
      card: second,
      before: guardedAnswer(404),
      now: pictureAnswer("image/webp", realWebp),
    });
  });

  it("is left as it was when a set is refused between its check and its write", async () => {
    const [owner, builder] = await Promise.all([
      signedInApi(idp, "builder"),
      signedInApi(idp, "builder"),
    ]);
    const app = await liveApp(owner);
    await owner.api.apps.members.add(app, {
      type: "person",
      id: builder.userId,
      role: "builder",
    });
    const by = await builder.api.whoami();

    let refused = "";
    const events = await auditedDuring(async () => {
      refused = await outcome(
        setPicture(
          // Their share taken away after the call let them in.
          racing(async () => {
            await owner.api.apps.members.remove(app, {
              type: "person",
              id: builder.userId,
            });
          }),
          by,
          app,
          1,
          realWebp
        )
      );
    });

    expect({
      refused,
      audited: events.filter(
        ({ action }) => action === "app.version.picture_set"
      ).length,
      overview: await overviewPicture(owner, app),
      // Its own object went.
      kept: await keptPictures(app),
    }).toStrictEqual({
      refused: "app.not_found",
      audited: 0,
      overview: null,
      kept: 0,
    });
  });
});
