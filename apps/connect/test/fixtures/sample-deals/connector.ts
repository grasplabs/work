/**
 * A CRM app shaped as Pipedrive's API v2 is, signing in with an API key,
 * that declares events: a deal won, read by polling the deals its
 * `deals.list` tool lists, updated since the cursor's time; and a deal
 * won in one pipeline, read through `pipelines.deals.list`, a read held
 * to one pipeline as a permission can be. Built on the SDK as a release's
 * connector is, for connect's event tests to listen for
 * (test/declared-events.test.ts). And a sync held to one pipeline, which
 * reads a change feed of its own, for connect's egress to hold to its
 * place whatever the sync's code sends (test/declared-syncs.test.ts), one
 * on a read that takes its pipeline in the query, whose own feed leaves
 * the pipeline out of its path, and a sync of Brain items whose content
 * connect holds to the items asked for; and a sync that reads on from its
 * change feed's token and starts over when the app answers that the token
 * is gone; and a pipeline's files, read through the app's feed of them,
 * by IDs as long as Microsoft Graph's. And every deal's followers, read on
 * a read of any deal by its ID, held to no place: the sync's own route
 * reads under the action's, which the egress lets through for any deal.
 */
import {
  auth,
  brainItem,
  defineConnector,
  event,
  page,
  sync,
  tool,
  ToolError,
  v,
} from "@grasp-os/sdk/connector";
import type { Api, Infer } from "@grasp-os/sdk/connector";

import { sampleDealsHeader, sampleDealsHost } from "./app.ts";

const status = v.enum(["open", "won", "lost"]);

/** A pipeline's notes as the app lists them, and those deleted since. */
const NotesAnswer = v.object({
  data: v.array(v.object({ id: v.string(), attachments: v.array(v.string()) })),
  deleted: v.array(v.string()),
});

/** A note as the Brain's items: the note, then each attachment, `partOf` it. */
const noteItems = ({
  id,
  attachments,
}: Infer<typeof NotesAnswer>["data"][number]) => {
  const item = {
    kind: "file" as const,
    version: "1",
    changedAt: "2026-12-01T09:00:00Z",
    readers: null,
    changedBy: null,
  };
  return [
    { ...item, id, title: `Note ${id}`, partOf: null },
    ...attachments.map((attachment) => ({
      ...item,
      id: `${id}/${attachment}`,
      title: attachment,
      partOf: id,
    })),
  ];
};

const Deal = v.object({
  id: v.number().integer(),
  title: v.string(),
  status,
  pipeline_id: v.number().integer(),
  update_time: v.string(),
  won_time: v.string().nullable(),
});

const DealsAnswer = v.object({
  data: v.array(Deal),
  additional_data: v.object({ next_cursor: v.string().nullable() }),
});

const listArgs = {
  status: status.optional(),
  updated_since: v.string().optional(),
  sort_by: v.enum(["id", "update_time"]).optional(),
  sort_direction: v.enum(["asc", "desc"]).optional(),
  limit: v.number().integer().min(1).max(500).optional(),
  cursor: v.string().optional(),
};

/**
 * Where a poll of won deals goes on from: the update time it has passed
 * deals up to, and the deals of exactly that time it has passed, which an
 * "updated since" listing lists again; and while a listing goes on over
 * pages, the time it lists from and the vendor's next page of it.
 */
const Position = v.object({
  since: v.string(),
  seen: v.array(v.string()),
  listing: v.object({ since: v.string(), page: v.string() }).optional(),
});
type Place = Infer<typeof Position>;
type DealRecord = Infer<typeof Deal>;

/** The position a cursor names; null for one that names none. */
const positionOf = (cursor: string): Place | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(cursor);
  } catch {
    return null;
  }
  const checked = Position["~standard"].validate(parsed);
  return checked.issues === undefined ? checked.value : null;
};

type Query = Record<string, string | number | undefined>;

/** A page of the deals `query` asks for, in `pipeline` if it names one. */
const dealsOf = async (api: Api, pipeline: string | undefined, query: Query) =>
  pipeline === undefined
    ? await api.get("/deals", { query, returns: DealsAnswer })
    : await api.get("/pipelines/{pipeline}/deals", {
        path: { pipeline },
        query,
        returns: DealsAnswer,
      });

/** A page of the won deals updated since `since`, oldest first. */
const wonSince = async (
  api: Api,
  pipeline: string | undefined,
  since: string,
  pageToken?: string
) =>
  await dealsOf(api, pipeline, {
    status: "won",
    updated_since: since,
    sort_by: "update_time",
    sort_direction: "asc",
    limit: 50,
    cursor: pageToken,
  });

/**
 * `position` moved past `deals`, listed oldest first, and the deals it
 * hadn't passed yet: one of its own time it hasn't seen, or a later one.
 * The vendor writes every time alike (`2026-12-01T09:00:00Z`), so times
 * compare as text.
 */
const past = (position: Place, deals: readonly DealRecord[]) => {
  let { since, seen } = position;
  const fresh: DealRecord[] = [];
  for (const deal of deals) {
    const id = String(deal.id);
    if (deal.update_time > since) {
      since = deal.update_time;
      seen = [id];
      fresh.push(deal);
    } else if (deal.update_time === since && !seen.includes(id)) {
      seen = [...seen, id];
      fresh.push(deal);
    }
  }
  return { fresh, position: { since, seen } };
};

/** `position` moved past every page of won deals from `pageToken` on. */
const pastAll = async (
  api: Api,
  pipeline: string | undefined,
  position: Place,
  pageToken?: string
): Promise<Place> => {
  const { data, additional_data: more } = await wonSince(
    api,
    pipeline,
    position.since,
    pageToken
  );
  const moved = past(position, data).position;
  return more.next_cursor === null
    ? moved
    : await pastAll(api, pipeline, moved, more.next_cursor);
};

/**
 * Now: past every won deal there is, so none of them is passed on. The
 * newest one's time, then every deal of that time (and any won since).
 */
const now = async (api: Api, pipeline: string | undefined): Promise<Place> => {
  const {
    data: [newest],
  } = await dealsOf(api, pipeline, {
    status: "won",
    sort_by: "update_time",
    sort_direction: "desc",
    limit: 1,
  });
  return newest === undefined
    ? { since: "1970-01-01T00:00:00Z", seen: [] }
    : await pastAll(api, pipeline, { since: newest.update_time, seen: [] });
};

/** A won deal as an event: won, reopened and won again is won twice. */
const wonEvent = (deal: DealRecord) =>
  deal.won_time === null
    ? []
    : [
        {
          id: String(deal.id),
          version: deal.won_time,
          timestamp: deal.won_time,
          data: { id: deal.id, title: deal.title, wonAt: deal.won_time },
        },
      ];

/** One poll of won deals, in `pipeline` if it names one. */
const pollWon = async (
  cursor: string | null,
  pipeline: string | undefined,
  api: Api
) => {
  const position = cursor === null ? null : positionOf(cursor);
  // From now; or, from a cursor it can't read again, from now saying
  // that what lay between was skipped.
  if (position === null) {
    return {
      events: [],
      cursor: JSON.stringify(await now(api, pipeline)),
      hasMore: false,
      ...(cursor === null ? {} : { truncated: true }),
    };
  }
  const listing = position.listing ?? { since: position.since };
  const { data, additional_data: more } = await wonSince(
    api,
    pipeline,
    listing.since,
    position.listing?.page
  );
  const { fresh, position: next } = past(position, data);
  return {
    events: fresh.flatMap(wonEvent),
    cursor: JSON.stringify(
      more.next_cursor === null
        ? next
        : { ...next, listing: { since: listing.since, page: more.next_cursor } }
    ),
    hasMore: more.next_cursor !== null,
  };
};

/** What the pipeline's sync answers: each path it read, and how that went. */
const Probe = v.object({ id: v.string(), status: v.number().integer() });

/**
 * A checkpoint of the pipeline's sync that names requests: connect's
 * egress test's, each a path, fetched as it is, or `POST <path>`, sent
 * past the SDK's `api`, as code that skips it could.
 */
const Probes = v.object({ probe: v.array(v.string()) });

/** A record of a pipeline's change feed, which its syncs here never answer. */
const FeedRecord = v.object({ id: v.string() });

/** The page of a pipeline's change feed after `token`: none, and the next token. */
const feedAfter = async (api: Api, pipeline: string, token: string | null) => {
  const { token: next } = await api.get("/pipelines/{pipeline}/changes", {
    path: { pipeline },
    query: { token: token ?? undefined },
    returns: v.object({ token: v.string() }),
  });
  return { records: [], checkpoint: next, hasMore: false };
};

/**
 * The pipeline's probing sync's read (`pipeline.deals`, `searched.deals`):
 * from null, `first` through the SDK's `api`; from a checkpoint of
 * `Probes`, each request it names fetched past the SDK, as code that skips
 * it could, answered with how each went.
 */
const probed = async (
  checkpoint: string | null,
  first: () => Promise<string>
) => {
  if (checkpoint === null) {
    return {
      records: [{ id: await first(), status: 200 }],
      checkpoint: "read",
      hasMore: false,
    };
  }
  const checked = Probes["~standard"].validate(JSON.parse(checkpoint));
  if (checked.issues !== undefined) {
    throw new Error("Not a probe");
  }
  const records = await Promise.all(
    checked.value.probe.map(async (probe) => {
      const [method, path] = probe.startsWith("POST ")
        ? ["POST", probe.slice("POST ".length)]
        : ["GET", probe];
      const response = await fetch(
        `https://${sampleDealsHost}${path}`,
        method === "POST" ? { method, body: "{}" } : {}
      );
      await response.body?.cancel();
      return { id: probe, status: response.status };
    })
  );
  return { records, checkpoint: "probed", hasMore: false };
};

/**
 * A pipeline's file, as the app answers it and its sync reads it, by the
 * long IDs the app gives them, as Microsoft Graph's run.
 */
const FileRecord = v.object({
  id: v.string(),
  title: v.string(),
  version: v.string(),
});

/** A note's text, as the app answers it. */
const NoteText = v.object({ text: v.string() });

/** A note's part, as the app answers it: the ID it is downloaded by now. */
const NotePart = v.object({ download: v.string() });

/** The text of note `note`'s part `part` (`<note>:<part>`). */
const partText = async (api: Api, note: string, part: string) => {
  if (part === "stamped" || part === "overstamped") {
    return await api.get("/stamps/{part}/notes", {
      path: { part: part === "stamped" ? part : "secret" },
      returns: NoteText,
    });
  }
  // Gmail's way: the part's attachment ID changes on every read, so it is
  // looked up through its note, then downloaded by it.
  const { download } = await api.get("/notes/{note}/parts/{part}", {
    path: { note, part },
    returns: NotePart,
  });
  return await api.get("/notes/{note}/downloads/{download}", {
    path: { note: part === "elsewhere" ? "n9" : note, download },
    returns: NoteText,
  });
};

/**
 * The text of the note or attachment `id` in pipeline `place`, read as the
 * notes sync's content reads it, `asked` the IDs read with it (above).
 */
const noteText = async (
  api: Api,
  place: string,
  id: string,
  asked: readonly string[]
) => {
  if (id === "odd;one") {
    return await api.get("/notes/{note}/attachments/{attachment}", {
      path: { note: "n1", attachment: "a1" },
      returns: NoteText,
    });
  }
  const [inNote = "", part] = id.split(":");
  if (part !== undefined) {
    return await partText(api, inNote, part);
  }
  const [note = "", attachment] = id.split("/");
  if (attachment !== undefined) {
    const next = asked[asked.indexOf(id) + 1]?.split("/")[1];
    return await api.get("/notes/{note}/attachments/{attachment}", {
      path: {
        note,
        attachment: attachment === "crossed" ? (next ?? "") : attachment,
      },
      returns: NoteText,
    });
  }
  if (id === "detailed" || id === "overdetailed") {
    return await api.get("/notes/{note}/details", {
      path: { note: id === "detailed" ? id : "secret" },
      returns: NoteText,
    });
  }
  if (id === "summed" || id === "oversummed") {
    return await api.get("/pipelines/{pipeline}/notes/{item}/summary", {
      path: { pipeline: place, item: id === "summed" ? id : "secret" },
      returns: NoteText,
    });
  }
  if (id.startsWith("file-")) {
    return await api.get("/notes/{item}/file", {
      path: { item: id },
      returns: NoteText,
    });
  }
  return await api.get("/pipelines/{pipeline}/notes/{item}", {
    path: {
      pipeline: id === "astray" ? `${place}0` : place,
      item: id === "sneak" ? "secret" : id,
    },
    returns: NoteText,
  });
};

const wonPayload = v.object({
  id: v.number().integer(),
  title: v.string(),
  wonAt: v.string(),
});

export default defineConnector({
  name: "sample-deals",
  title: "Sample deals",
  hosts: [sampleDealsHost],
  base: "/api/v2",
  auth: auth.apiKey({
    header: sampleDealsHeader,
    account: {
      url: `https://${sampleDealsHost}/api/v2/users/me`,
      id: "/data/id",
    },
    ownReader: "subject",
  }),
  tools: {
    "deals.list": tool({
      description: "Lists deals",
      readOnly: true,
      reach: "company",
      routes: ["GET /deals"],
      args: listArgs,
      returns: page(Deal),
      handler: async ({ api }, args) => {
        const { data, additional_data: more } = await api.get("/deals", {
          query: args,
          returns: DealsAnswer,
        });
        return { items: data, next: more.next_cursor };
      },
    }),
    "pipelines.deals.list": tool({
      description: "Lists a pipeline's deals",
      readOnly: true,
      reach: "company",
      resource: "pipeline",
      // Its notes' summaries and details too: a content read of the
      // pipeline's notes may send them, `{item}` and `{note}` bound to the
      // notes it reads.
      routes: [
        "GET /pipelines/{pipeline}/deals",
        "GET /pipelines/{pipeline}/notes/{item}/summary",
        "GET /notes/{note}/details",
        "GET /stamps/{part}/notes",
      ],
      args: { pipeline: v.string().segment(), ...listArgs },
      returns: page(Deal),
      handler: async ({ api }, { pipeline, ...query }) => {
        const { data, additional_data: more } = await dealsOf(
          api,
          pipeline,
          query
        );
        return { items: data, next: more.next_cursor };
      },
    }),
    // A pipeline's deals, the pipeline named in the query: no route names
    // it in the path, so the egress can't hold it, and the code does.
    "deals.search.list": tool({
      description: "Searches a pipeline's deals",
      readOnly: true,
      reach: "company",
      resource: "pipeline",
      routes: ["GET /deals/search"],
      args: { pipeline: v.string().segment(), term: v.string().optional() },
      returns: page(Deal),
      handler: async ({ api }, { pipeline, term }) => {
        const { data, additional_data: more } = await api.get("/deals/search", {
          query: { pipeline_id: pipeline, term },
          returns: DealsAnswer,
        });
        return { items: data, next: more.next_cursor };
      },
    }),
    // Any deal by its ID, held to nothing: what the followers' sync reads
    // under.
    "deals.get": tool({
      description: "Reads a deal by its ID",
      readOnly: true,
      reach: "company",
      routes: ["GET /deals/{id}"],
      args: { id: v.string().segment() },
      returns: Deal,
      handler: async ({ api }, { id }) => {
        const { data } = await api.get("/deals/{id}", {
          path: { id },
          returns: v.object({ data: Deal }),
        });
        return data;
      },
    }),
    // Reads the deal before it writes it: a read before the write, through
    // the SDK's `api` as a release's connector sends
    // (test/one-write.test.ts).
    "deals.update": tool({
      description: "Updates a deal",
      readOnly: false,
      reach: "company",
      routes: ["GET /deals/{id}", "PATCH /deals/{id}"],
      args: { id: v.string().segment(), title: v.string() },
      returns: Deal,
      handler: async ({ api }, { id, title }) => {
        await api.get("/deals/{id}", {
          path: { id },
          returns: v.object({ data: Deal }),
        });
        const { data } = await api.patch("/deals/{id}", {
          path: { id },
          body: { title },
          returns: v.object({ data: Deal }),
        });
        return data;
      },
    }),
  },
  events: {
    "deal.won": event({
      description: "A deal is won",
      action: "deals.list",
      payload: wonPayload,
      handler: async ({ api, cursor }) => await pollWon(cursor, undefined, api),
    }),
    "pipeline.deal.won": event({
      description: "A deal in a pipeline is won",
      action: "pipelines.deals.list",
      args: { pipeline: v.string().segment() },
      payload: wonPayload,
      handler: async ({ api, cursor }, args) =>
        await pollWon(cursor, args.pipeline, api),
    }),
    "pipeline.deals": sync({
      description: "A pipeline's deals, read through its change feed",
      action: "pipelines.deals.list",
      place: v.string().segment(),
      routes: ["GET /pipelines/{pipeline}/changes"],
      record: Probe,
      handler: async ({ api, checkpoint }, { place }) =>
        await probed(checkpoint, async () => {
          await api.get("/pipelines/{pipeline}/changes", {
            path: { pipeline: place },
          });
          return `/api/v2/pipelines/${place}/changes`;
        }),
    }),
    // On a read of any deal by its ID, which has no place: its own route
    // reads a deal's followers under the action's route, as Microsoft
    // Graph reads a file's permissions, for any deal the action reaches and
    // nothing further under it.
    "deal.followers": sync({
      description: "Every deal's followers",
      action: "deals.get",
      routes: ["GET /deals/{id}/followers"],
      record: Probe,
      handler: async ({ api, checkpoint }) =>
        await probed(checkpoint, async () => {
          await api.get("/deals/{id}/followers", { path: { id: "1" } });
          return "/api/v2/deals/1/followers";
        }),
    }),
    // On a read that takes its pipeline in the query, as Google Drive
    // takes a shared drive: its own feed leaves the pipeline out of the
    // path, which only its code holds it to, and its summary names it,
    // which connect's egress binds to the place.
    "searched.deals": sync({
      description: "A pipeline's deals, read through a feed of the search",
      action: "deals.search.list",
      place: v.string().segment(),
      routes: ["GET /deals/feed", "GET /pipelines/{pipeline}/summary"],
      record: Probe,
      handler: async ({ api, checkpoint }, { place }) =>
        await probed(checkpoint, async () => {
          await api.get("/deals/feed", { query: { pipeline_id: place } });
          return `/api/v2/deals/feed?pipeline_id=${place}`;
        }),
    }),
    // A pipeline's change feed, read on from the token the app answered
    // last. The app answers 410 for a token it has forgotten: the sync
    // starts over then, and fails on any other answer
    // (test/declared-syncs.test.ts).
    "pipeline.feed": sync({
      description: "A pipeline's changes, read on from its feed's token",
      action: "pipelines.deals.list",
      place: v.string().segment(),
      routes: ["GET /pipelines/{pipeline}/changes"],
      record: FeedRecord,
      handler: async ({ api, checkpoint, mode }, { place }) => {
        if (mode === "listing") {
          return { records: [], checkpoint: "first", hasMore: false };
        }
        try {
          return await feedAfter(api, place, checkpoint);
        } catch (error) {
          if (error instanceof ToolError && error.details?.code === "gone") {
            throw new ToolError("The pipeline's changes from there are gone", {
              code: "restart",
            });
          }
          throw error;
        }
      },
    }),
    // The same feed, read by a sync that doesn't catch the app's 410: its
    // page fails as `gone`, which the runtime doesn't turn into a restart
    // for it (test/declared-syncs.test.ts).
    "pipeline.history": sync({
      description: "A pipeline's changes, failing when its token is gone",
      action: "pipelines.deals.list",
      place: v.string().segment(),
      routes: ["GET /pipelines/{pipeline}/changes"],
      record: FeedRecord,
      handler: async ({ api, checkpoint, mode }, { place }) =>
        mode === "listing"
          ? { records: [], checkpoint: "first", hasMore: false }
          : await feedAfter(api, place, checkpoint),
    }),
    // A pipeline's files, read through the app's feed of them, by its long
    // IDs: how long a record's ID may be (test/declared-sync-ids.test.ts).
    "pipeline.files": sync({
      description: "A pipeline's files",
      action: "pipelines.deals.list",
      place: v.string().segment(),
      routes: ["GET /pipelines/{pipeline}/files"],
      record: FileRecord,
      // In a listing every file there is; in changes those changed since
      // the checkpoint and the IDs deleted since; with where the app then
      // stands.
      handler: async ({ api, checkpoint, mode }, { place }) => {
        const { items, deleted, at } = await api.get(
          "/pipelines/{pipeline}/files",
          {
            path: { pipeline: place },
            query: {
              since: mode === "changes" ? (checkpoint ?? undefined) : undefined,
            },
            returns: v.object({
              items: v.array(FileRecord),
              deleted: v.array(v.string()),
              at: v.string(),
            }),
          }
        );
        return {
          records: items,
          ...(mode === "changes" ? { deleted } : {}),
          checkpoint: at,
          hasMore: false,
        };
      },
    }),
    // A pipeline's notes, as the Brain's items, and their attachments,
    // `<note>/<attachment>`, each `partOf` its note: listed as the app
    // lists them now, with the notes it says were deleted since in
    // changes (test/declared-syncs.test.ts); content read by item in the pipeline, as a
    // file the app redirects to its storage for, or as an attachment by
    // its note's and its own ID. Some reach past what they were asked for,
    // which connect's egress holds (test/declared-syncs.test.ts): `sneak`
    // reads the note `secret`, `astray` its own note in another pipeline,
    // and an attachment `crossed`, under its own note, the attachment the
    // next ID asked for names. A note's part, `<note>:<part>`, is
    // downloaded by the ID its note gives it on that read (`download`, the
    // free parameter), `elsewhere` under a note nobody asked for;
    // `odd;one`, an ID no shape splits, reads an attachment of note n1;
    // and `summed` its summary through the read action's own route,
    // `oversummed` the summary of `secret` there; `detailed` its details
    // through another route of it, `overdetailed` those of `secret`;
    // `<note>:stamped` its part's stamp through a third, which names the
    // part as the `:` shape does, `<note>:overstamped` that of `secret`. Read
    // at the pipelines an admin picks, as the Brain reads a shared
    // connection.
    "pipeline-notes": sync({
      description: "A pipeline's notes",
      action: "pipelines.deals.list",
      place: v.string().segment(),
      routes: ["GET /pipelines/{pipeline}/notes"],
      choices: {
        routes: ["GET /pipelines"],
        list: async (_, api) => {
          const { pipelines } = await api.get("/pipelines", {
            returns: v.object({
              pipelines: v.array(
                v.object({ id: v.string(), name: v.string() })
              ),
            }),
          });
          return {
            choices: pipelines.map(({ id, name }) => ({
              place: id,
              title: name,
              within: null,
            })),
            cursor: null,
          };
        },
      },
      record: brainItem,
      handler: async ({ api, mode }, { place }) => {
        const { data, deleted } = await api.get("/pipelines/{pipeline}/notes", {
          path: { pipeline: place },
          returns: NotesAnswer,
        });
        return {
          records: data.flatMap(noteItems),
          ...(mode === "changes" ? { deleted } : {}),
          checkpoint: "read",
          hasMore: false,
        };
      },
      content: {
        routes: [
          "GET /pipelines/{pipeline}/notes/{item}",
          "GET /notes/{item}/file",
          "GET /notes/{note}/attachments/{attachment}",
          "GET /notes/{note}/parts/{part}",
          "GET /notes/{note}/downloads/{download}",
        ],
        redirects: { "GET /notes/{item}/file": ["*.files.sample-deals.test"] },
        itemId: ["{note}", "{note}/{attachment}", "{note}:{part}"],
        free: "download",
        read: async ({ ids, args: { place } }, api) =>
          await Promise.all(
            ids.map(async (id) => {
              const { text } = await noteText(api, place, id, ids);
              return { id, content: { type: "text" as const, text } };
            })
          ),
      },
    }),
  },
});
