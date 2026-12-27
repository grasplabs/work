import { questionMaxLength } from "@grasp-os/brain/contract";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";

import { organizationId } from "../../src/auth/membership-sql.ts";
import type { SourceRef } from "../../src/brain/index.ts";
import { BrainSourcesRpc } from "../../src/brain/sources-rpc.ts";
import { chatAgentId } from "../../src/chat/assistant/scope.ts";
import { personalWorkspaceId } from "../../src/chat/rpc.ts";
import { captureRead } from "../../src/connections/captures/capture.ts";
import { captureIdOf } from "../../src/connections/captures/key.ts";
import { connectDb } from "../test-env.ts";
import { markedText, askedOfMarkers } from "./asked.ts";
import {
  sessionOf,
  answer,
  stranger,
  unchecked,
  showingEntities,
} from "./probe.ts";
import type { Probing, Answer, Probe } from "./probe.ts";
import { recallFixture } from "./recall-fixture.ts";
import {
  missingCapture,
  whollyHidden,
  pastAll,
  missingSource,
} from "./store-access.ts";
import { versionChangeProbe } from "./version-change.ts";

// Probes of the Sources page's RPC (`session.brainSources`).

/** The Sources page's RPC for `personId`, signed in as a member. */
export const sourcesAs = (personId: string): BrainSourcesRpc =>
  new BrainSourcesRpc(
    env,
    async () => await Promise.resolve(sessionOf(personId))
  );

/** A new admin of the organization, as core's records keep one: their ID. */
const adminMemberOf = async (): Promise<string> => {
  const userId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (?, 'Admin', ?, 1, ?, ?)"
    ).bind(userId, `${userId}@acme.test`, Date.now(), Date.now()),
    env.DB.prepare(
      "INSERT INTO members (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'admin', ?)"
    ).bind(crypto.randomUUID(), organizationId, userId, Date.now()),
  ]);
  return userId;
};

/** WebVTT captions holding every marker: a file the extractor reads. */
const markedFile = (markers: readonly string[]) => ({
  name: "Captions.vtt",
  bytes: new TextEncoder().encode(
    `WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n${markedText(markers)}\n`
  ),
});

/** A file of the reader's own, holding nothing of anyone else's. */
const plainFile = () => ({
  name: "Own.vtt",
  bytes: new TextEncoder().encode(
    "WEBVTT\n\n00:00:00.000 --> 00:00:05.000\nTheir own words\n"
  ),
});

/**
 * Asks `ask` of an upload no one made (`nothing`) and of each of the
 * reader's hidden uploads (`hidden`), from one place, so their answers
 * compare whole; then of one named by the markers, of one of the
 * reader's own (an upload made for it, which they may act on), and as
 * someone who isn't a member.
 */
const askedOfUploads = async (
  { personId, hiddenUploads = [], markers }: Probing,
  ask: (
    asking: BrainSourcesRpc,
    uploadId: string,
    file: { name: string; bytes: Uint8Array }
  ) => Promise<unknown>
): Promise<Answer[]> => {
  const askOf = async (
    name: string,
    uploadId: string,
    about?: Answer["about"],
    as = personId,
    file = markedFile(markers)
  ) =>
    await answer(
      name,
      async () => await ask(sourcesAs(as), uploadId, file),
      about
    );
  const asked: Answer[] = [
    await askOf("an upload no one made", crypto.randomUUID(), "nothing"),
  ];
  for (const [index, uploadId] of hiddenUploads.entries()) {
    // oxlint-disable-next-line no-await-in-loop -- one upload at a time
    asked.push(await askOf(`hidden upload ${index}`, uploadId, "hidden"));
  }
  // One of their own to act on, as an answer too, for everyone: it holds
  // nothing of anyone else's, and lands in the shared store, which a
  // reader whose own store was erased still adds to.
  let own: string = crypto.randomUUID();
  const made = await answer("a file of their own, to act on", async () => {
    const uploaded = await sourcesAs(personId).upload(
      plainFile(),
      {
        kind: "everyone",
      },
      crypto.randomUUID()
    );
    own = uploaded.source.id;
    return uploaded;
  });
  asked.push(
    made,
    await askOf("an upload named by the markers", markers.join("")),
    // Their own, with nothing of anyone else's in what it adds.
    await askOf("their own upload", own, undefined, personId, plainFile()),
    await askOf(
      "as someone who isn't a member",
      hiddenUploads[0] ?? own,
      undefined,
      stranger()
    )
  );
  return asked;
};

/** When the probes' own captures were read: a fixed time. */
const capturedAt = new Date("2026-01-05T09:00:00.000Z");

/**
 * A read of `personId`'s own, kept as capture keeps it, holding nothing of
 * anyone else's, through a native connection of theirs connect now holds:
 * its source, which they may forget.
 */
const ownCapture = async (personId: string): Promise<SourceRef> => {
  const connectionId = `connection-${crypto.randomUUID()}`;
  const now = capturedAt.getTime();
  await connectDb()
    .prepare(
      "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, created_at, updated_at) VALUES (?, 'google', 'personal', ?, 'active', 'native', 'google-workspace', ?, ?)"
    )
    .bind(connectionId, personId, now, now)
    .run();
  const item = crypto.randomUUID();
  await captureRead(
    env,
    {
      workspaceId: personalWorkspaceId(personId),
      agentId: chatAgentId,
      chatId: chatIdSchema.parse(crypto.randomUUID()),
      personId,
      runId: crypto.randomUUID(),
    },
    connectionId,
    "gmail.users.messages.get",
    { userId: `${personId}@acme.test`, id: item },
    {
      result: {
        output: JSON.stringify({ id: item, snippet: "Plain words" }),
        provenance: [item],
        keep: true,
      },
      readAt: new Date(now),
    }
  );
  return {
    producer: "capture",
    id: await captureIdOf(
      connectionId,
      personId,
      "gmail.users.messages.get",
      item
    ),
  };
};

/**
 * Forgetting a capture (connections/captures/forgetting.ts): every hidden
 * source, someone else's capture among them, answers as a capture no one kept
 * and changes nothing; so does one named by the markers, and one of another
 * kind. The reader's own capture, forgotten twice, as an answer too: it
 * holds nothing of anyone else's.
 */
const askedOfCaptures = async ({
  personId,
  hiddenVersions,
  markers,
}: Probing): Promise<Answer[]> => {
  const asking = sourcesAs(personId);
  // One call for each, so what it answers differs by what was named alone.
  const ask = async (
    name: string,
    source: SourceRef,
    about?: Answer["about"],
    as = asking
  ) =>
    await answer(
      name,
      async () => {
        await as.forgetCapture(source);
      },
      about
    );
  const asked: Answer[] = [
    await ask("a capture no one kept", missingCapture(), "nothing"),
  ];
  for (const [index, source] of whollyHidden(hiddenVersions).entries()) {
    // oxlint-disable-next-line no-await-in-loop -- one at a time
    const answered = await ask(`hidden source ${index}`, source, "hidden");
    asked.push(answered);
  }
  const own = await ownCapture(personId);
  asked.push(
    await answer("their own capture, forgotten", async () => {
      await asking.forgetCapture(own);
    }),
    await ask("their own capture", own),
    await ask(
      "a capture named by the markers",
      unchecked({ producer: "capture", id: `${markers.join("")}/x` })
    ),
    await ask(
      "an unknown producer named by the markers",
      unchecked({ producer: markers.join(""), id: own.id })
    ),
    await ask(
      "as someone who isn't a member",
      own,
      undefined,
      sourcesAs(stranger())
    )
  );
  return asked;
};

/** A source as the page names it after a list: its time as ISO 8601. */
const pageAfter = (source: SourceRef) => ({
  addedAt: pastAll.toISOString(),
  source,
});

/**
 * The Brain's Sources page (brain/sources-rpc.ts): each method as the
 * signed-in person, over what core's members answer, with what a page
 * sends back (a page's place, a version) and what a client outside
 * TypeScript could send instead.
 */
export const sourcesProbes = {
  runBookmark: async ({ personId, hiddenVersions }) => {
    const asking = sourcesAs(personId);
    return [
      await answer(
        "a result no one saved",
        async () => await asking.runBookmark(crypto.randomUUID(), true),
        "nothing"
      ),
      ...(await Promise.all(
        hiddenVersions
          .filter(({ source }) => source.producer === "run")
          .map(
            async ({ source }) =>
              await answer(
                "someone else's run",
                async () => await asking.runBookmark(source.id, true),
                "hidden"
              )
          )
      )),
      await answer(
        "private bookmarks",
        async () => await asking.list(null, true)
      ),
    ];
  },
  list: async ({ personId, hiddenVersions, markers }) => {
    const asked: Answer[] = [
      await answer(
        "every source they may read",
        async () => await sourcesAs(personId).list()
      ),
      await answer(
        "a null page start",
        async () => await sourcesAs(personId).list(unchecked(null))
      ),
      await answer(
        "after a source no one added",
        async () => await sourcesAs(personId).list(pageAfter(missingSource())),
        "nothing"
      ),
    ];
    for (const [index, { source }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one listing at a time
      const answered = await answer(
        `after hidden source ${index}`,
        async () => await sourcesAs(personId).list(pageAfter(source)),
        "hidden"
      );
      asked.push(answered);
    }
    asked.push(
      await answer(
        "as someone who isn't a member",
        async () => await sourcesAs(stranger()).list()
      ),
      await answer(
        "after a moment named by the markers",
        async () =>
          await sourcesAs(personId).list({
            addedAt: markers.join(" "),
            source: missingSource(),
          })
      ),
      await answer(
        "after an unknown producer named by the markers",
        async () =>
          await sourcesAs(personId).list(
            pageAfter(unchecked({ producer: markers.join(""), id: "x" }))
          )
      )
    );
    return asked;
  },
  versions: async ({ personId, hiddenVersions, markers }) => {
    const asked: Answer[] = [
      await answer(
        "a source no one added",
        async () => await sourcesAs(personId).versions(missingSource()),
        "nothing"
      ),
    ];
    for (const [index, source] of whollyHidden(hiddenVersions).entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one listing at a time
      const answered = await answer(
        `hidden source ${index}`,
        async () => await sourcesAs(personId).versions(source),
        "hidden"
      );
      asked.push(answered);
    }
    const hidden = hiddenVersions[0]?.source ?? missingSource();
    asked.push(
      await answer(
        "as someone who isn't a member",
        async () => await sourcesAs(stranger()).versions(hidden)
      ),
      await answer(
        "an unknown producer named by the markers",
        async () =>
          await sourcesAs(personId).versions(
            unchecked({ producer: markers.join(""), id: hidden.id })
          )
      )
    );
    return asked;
  },
  learned: showingEntities(
    versionChangeProbe(
      async (as, source, version) =>
        await sourcesAs(as?.personId ?? stranger()).learned(source, version)
    )
  ),
  read: async ({ personId, hiddenVersions, markers }) => {
    const asked: Answer[] = [
      await answer(
        "a source no one added",
        async () => await sourcesAs(personId).read(missingSource(), 1),
        "nothing"
      ),
    ];
    for (const [index, { source, version }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time
      const answered = await answer(
        `hidden version ${index}`,
        async () => await sourcesAs(personId).read(source, version),
        "hidden"
      );
      asked.push(answered);
    }
    const hidden = hiddenVersions[0]?.source ?? missingSource();
    asked.push(
      await answer(
        "as someone who isn't a member",
        async () => await sourcesAs(stranger()).read(hidden, 1)
      ),
      await answer(
        "an unknown producer named by the markers",
        async () =>
          await sourcesAs(personId).read(
            unchecked({ producer: markers.join(""), id: hidden.id }),
            1
          )
      )
    );
    return asked;
  },
  // The page's search is recall with its own budget, never as of a
  // moment: every question of the markers and of their twins, as is, its
  // memories among it (the recall fixture's).
  search: async (probing) => {
    await recallFixture(probing);
    return [
      {
        ...(await answer(
          "the reader's own entity, which hidden relations name",
          async () => await sourcesAs(probing.personId).search("Plain")
        )),
        byMeaning: true,
      },
      ...(await askedOfMarkers(
        probing,
        [],
        async ({ question }) =>
          await sourcesAs(probing.personId).search(question),
        true
      )),
      await answer(
        "too long a question",
        async () =>
          await sourcesAs(probing.personId).search(
            `${probing.markers.join(" ")} `
              .repeat(questionMaxLength)
              .slice(0, questionMaxLength + 1)
          )
      ),
      await answer(
        "as someone who isn't a member",
        async () =>
          await sourcesAs(stranger()).search(probing.markers.join(" "))
      ),
    ];
  },
  // Uploads (brain/uploads.ts): every way to name one the reader may not
  // read answers as one no one made, and acts on nothing; an upload for
  // readers they may not choose is refused before anything is kept.
  uploadOf: async (probing) =>
    await askedOfUploads(
      probing,
      async (asking, uploadId) => await asking.uploadOf(uploadId)
    ),
  uploadVersion: async (probing) =>
    await askedOfUploads(
      probing,
      async (asking, uploadId, file) =>
        await asking.uploadVersion(uploadId, file, crypto.randomUUID())
    ),
  deleteUpload: async (probing) =>
    await askedOfUploads(probing, async (asking, uploadId) => {
      await asking.deleteUpload(uploadId);
    }),
  forgetCapture: askedOfCaptures,
  upload: async ({ personId, markers }) => [
    await answer(
      "a file of their own, for everyone",
      async () =>
        await sourcesAs(personId).upload(
          plainFile(),
          { kind: "everyone" },
          crypto.randomUUID()
        )
    ),
    await answer(
      "a file of their own, for only them",
      async () =>
        await sourcesAs(personId).upload(
          plainFile(),
          { kind: "me" },
          crypto.randomUUID()
        )
    ),
    await answer(
      "for a team named by the markers",
      async () =>
        await sourcesAs(personId).upload(
          markedFile(markers),
          unchecked({ kind: "team", teamId: markers.join("") }),
          crypto.randomUUID()
        )
    ),
    await answer(
      "for someone else alone",
      async () =>
        await sourcesAs(personId).upload(
          markedFile(markers),
          unchecked({ kind: "owner", personId: stranger() }),
          crypto.randomUUID()
        )
    ),
    await answer(
      "a file named by the markers that isn't what its name says",
      async () =>
        await sourcesAs(personId).upload(
          {
            name: `${markers.join(" ")}.vtt`,
            bytes: new TextEncoder().encode(markers.join(" ")),
          },
          { kind: "me" },
          crypto.randomUUID()
        )
    ),
    await answer(
      "as someone who isn't a member",
      async () =>
        await sourcesAs(stranger()).upload(
          markedFile(markers),
          {
            kind: "me",
          },
          crypto.randomUUID()
        )
    ),
  ],
  // The shared connections whose kept reads the reader may read
  // (GRA-1831): never one outside their audience, by its ID, name or
  // count; a connection's ID may hold a marker.
  connections: async ({ personId }) => [
    await answer(
      "the shared connections they may read",
      async () => await sourcesAs(personId).connections()
    ),
  ],
  // An admin's listing of shared uploads: each by its file's name, team
  // and uploader, never its text; refused to anyone else.
  sharedUploads: async ({ personId, markers }) => {
    const admin = await adminMemberOf();
    return [
      await answer(
        "as the reader",
        async () => await sourcesAs(personId).sharedUploads()
      ),
      await answer(
        "as an admin",
        async () => await sourcesAs(admin).sharedUploads()
      ),
      await answer(
        "as an admin, after a place named by the markers",
        async () =>
          await sourcesAs(admin).sharedUploads(
            unchecked({ uploadedAt: markers.join(" "), id: markers[0] })
          )
      ),
      await answer(
        "as someone who isn't a member",
        async () => await sourcesAs(stranger()).sharedUploads()
      ),
    ];
  },
} satisfies Record<
  | "list"
  | "runBookmark"
  | "versions"
  | "read"
  | "learned"
  | "search"
  | "connections"
  | "uploadOf"
  | "uploadVersion"
  | "deleteUpload"
  | "forgetCapture"
  | "upload"
  | "sharedUploads",
  Probe
>;
