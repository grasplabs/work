/**
 * An app whose syncs say how their places are found, written on
 * `@grasp-os/sdk/connector` as a release's connector is, for connect's
 * tests of a declared sync's places (test/declared-sync-places.test.ts):
 * `folders`, of the connection's own account, which it lists itself;
 * `sites`, which an admin picks from those it offers, with their names;
 * and `boards`, listed a request a team, more than one read's room, as
 * SharePoint's libraries are a request a site, so a read stops when its
 * room is spent and answers where the next goes on. And two syncs in no
 * place for test/sync-listeners.test.ts: `notes`, read by its own
 * account's read, and `receipts`, whose read reaches others. And three of
 * the Brain's items for test/brain-sources.test.ts: `brain-notes`, the
 * account's notes, a page of the app's at a time, each note's text read
 * by its ID (`GET /texts/{item}`); `brain-sites`, the items of the
 * sites an admin picked, each item's text read by its ID too, and a
 * site the app answers 404 `site_gone` for ended as that place gone
 * (`place_gone`);
 * `brain-folders`, the items of each folder the account lists (from a
 * cursor the app answers 410 for, its listing starts again), read by
 * the folder's own route, but at the folder `probe`, whose read first
 * asks for another folder's items past the SDK's `api`, as code that
 * skips it could; and `brain-receipts`, whose read reaches others;
 * beside them `notes-pages`, the same notes read the same way, but none
 * of the Brain's items.
 * Its listings are naive on purpose: from the cursor `probe` the folders'
 * listing fetches a folder, which its route `GET /folders/{folder}`
 * allows, and then the folder's own items, past the SDK's `api`, as code
 * that skips it could, so the tests show what connect's egress lets
 * through and what it refuses.
 */
import {
  auth,
  brainItem,
  defineConnector,
  page,
  sync,
  tool,
  ToolError,
  v,
} from "@grasp-os/sdk/connector";
import type { Api } from "@grasp-os/sdk/connector";

/** The app's API, which its connector calls. */
export const samplePlacesHost = "api.sample-places.test";

/** The header its key goes in. */
export const samplePlacesHeader = "x-places-key";

const Item = v.object({ id: v.string(), title: v.string() });
const Items = v.object({ items: v.array(Item) });

const Folders = v.object({
  folders: v.array(v.string()),
  next: v.string().nullable(),
});

const Teams = v.object({ teams: v.array(v.string()) });
const Boards = v.object({ boards: v.array(v.string()) });

const Sites = v.object({
  sites: v.array(
    v.object({ id: v.string(), name: v.string(), hub: v.string().nullable() })
  ),
  next: v.string().nullable(),
});

/** A sync's page that reads nothing: these tests are of its places. */
const nothing = async () =>
  await Promise.resolve({ records: [], checkpoint: "done", hasMore: false });

/** The sites an admin picks from, with their names, from `cursor`. */
const siteChoices = {
  routes: ["GET /sites"] as const,
  list: async ({ cursor }: { cursor: string | null }, api: Api) => {
    const { sites, next } = await api.get("/sites", {
      query: { from: cursor ?? undefined },
      returns: Sites,
    });
    return {
      choices: sites.map(({ id, name, hub }) => ({
        place: id,
        title: name,
        within: hub,
      })),
      cursor: next,
    };
  },
};

/**
 * A page of the account's notes, as the app answers them, and where the
 * next begins: a note shared with others names the accounts that may read
 * it (`sharedWith`).
 */
const NotePage = v.object({
  notes: v.array(
    v.object({
      id: v.string(),
      version: v.string(),
      title: v.string(),
      sharedWith: v.array(v.string()).optional(),
    })
  ),
  next: v.string().nullable(),
});

/** A note's text, as the app answers it. */
const NoteText = v.object({ text: v.string() });

/** An item of the app's as the Brain's syncs read it, its readers the accounts of `sharedWith`, else unsaid. */
const brainRecord = (
  id: string,
  title: string,
  version = "v1",
  sharedWith?: string[]
) => ({
  id,
  kind: "file" as const,
  version,
  changedAt: "2026-12-01T09:00:00Z",
  title,
  readers:
    sharedWith === undefined
      ? null
      : sharedWith.map((account) => ({
          kind: "account" as const,
          id: account,
        })),
  changedBy: null,
  partOf: null,
});

export default defineConnector({
  name: "sample-places",
  title: "Sample places",
  hosts: [samplePlacesHost],
  base: "/v1",
  auth: auth.apiKey({
    header: samplePlacesHeader,
    account: {
      url: `https://${samplePlacesHost}/v1/me`,
      id: "/id",
      email: "/email",
    },
    ownReader: "subject",
  }),
  tools: {
    "folders.items.list": tool({
      description: "Lists a folder's items",
      readOnly: true,
      reach: "own",
      resource: "folder",
      routes: ["GET /folders/{folder}/items"],
      args: { folder: v.string().segment() },
      returns: page(Item),
      handler: async ({ folder }, api) => {
        const { items } = await api.get("/folders/{folder}/items", {
          path: { folder },
          returns: Items,
        });
        return { items, next: null };
      },
    }),
    "boards.items.list": tool({
      description: "Lists a board's items",
      readOnly: true,
      reach: "own",
      resource: "board",
      routes: ["GET /boards/{board}/items"],
      args: { board: v.string().segment() },
      returns: page(Item),
      handler: async ({ board }, api) => {
        const { items } = await api.get("/boards/{board}/items", {
          path: { board },
          returns: Items,
        });
        return { items, next: null };
      },
    }),
    "notes.list": tool({
      description: "Lists the account's notes",
      readOnly: true,
      reach: "own",
      routes: ["GET /notes"],
      args: {},
      returns: page(Item),
      handler: async (_args, api) => {
        const { items } = await api.get("/notes", { returns: Items });
        return { items, next: null };
      },
    }),
    "receipts.list": tool({
      description:
        "Lists who read the account's messages, telling each sender it was read",
      readOnly: true,
      reach: "others",
      routes: ["GET /receipts"],
      args: {},
      returns: page(Item),
      handler: async (_args, api) => {
        const { items } = await api.get("/receipts", { returns: Items });
        return { items, next: null };
      },
    }),
    "sites.items.list": tool({
      description: "Lists a site's items",
      readOnly: true,
      reach: "company",
      resource: "site",
      routes: ["GET /sites/{site}/items"],
      args: { site: v.string().segment() },
      returns: page(Item),
      handler: async ({ site }, api) => {
        const { items } = await api.get("/sites/{site}/items", {
          path: { site },
          returns: Items,
        });
        return { items, next: null };
      },
    }),
  },
  events: {
    folders: sync({
      description: "The items of each of the account's folders",
      action: "folders.items.list",
      place: v.string().segment(),
      places: {
        routes: ["GET /folders", "GET /folders/{folder}"],
        list: async ({ cursor }, api) => {
          if (cursor === "probe") {
            for (const path of ["inbox", "inbox/items"]) {
              // oxlint-disable-next-line no-await-in-loop -- one after another
              const probed = await fetch(
                `https://${samplePlacesHost}/v1/folders/${path}`
              );
              // oxlint-disable-next-line no-await-in-loop -- one after another
              await probed.body?.cancel();
            }
            return { places: [], cursor: null };
          }
          const { folders, next } = await api.get("/folders", {
            query: { from: cursor ?? undefined },
            returns: Folders,
          });
          return { places: folders, cursor: next };
        },
      },
      record: Item,
      read: nothing,
    }),
    boards: sync({
      description: "The items of each board of each of the account's teams",
      action: "boards.items.list",
      place: v.string().segment(),
      places: {
        routes: ["GET /teams", "GET /teams/{team}/boards"],
        // The cursor is the index of the team the read starts at.
        list: async ({ cursor, deadline, requests }, api) => {
          const { teams } = await api.get("/teams", { returns: Teams });
          let sent = 1;
          const places: string[] = [];
          for (let at = Number(cursor ?? "0"); at < teams.length; at += 1) {
            if (sent === requests || Date.now() >= deadline) {
              return { places, cursor: String(at) };
            }
            // oxlint-disable-next-line no-await-in-loop -- one team after another
            const { boards } = await api.get("/teams/{team}/boards", {
              path: { team: teams[at] ?? "" },
              returns: Boards,
            });
            sent += 1;
            places.push(...boards);
          }
          return { places, cursor: null };
        },
      },
      record: Item,
      read: nothing,
    }),
    sites: sync({
      description: "The items of each site an admin picked",
      action: "sites.items.list",
      place: v.string().segment(),
      choices: siteChoices,
      record: Item,
      read: nothing,
    }),
    notes: sync({
      description: "The account's notes, in no place of their own",
      action: "notes.list",
      record: Item,
      read: nothing,
    }),
    receipts: sync({
      description: "Who read the account's messages",
      action: "receipts.list",
      record: Item,
      read: nothing,
    }),
    "notes-pages": sync({
      description: "The account's notes, a page of the app's at a time",
      action: "notes.list",
      record: Item,
      read: async ({ checkpoint }, api) => {
        const { notes, next } = await api.get("/notes", {
          query: { from: checkpoint ?? undefined },
          returns: NotePage,
        });
        return {
          records: notes.map(({ id, title }) => ({ id, title })),
          checkpoint: next ?? "end",
          hasMore: next !== null,
        };
      },
    }),
    "brain-notes": sync({
      description: "The account's notes, as the Brain's items",
      action: "notes.list",
      record: brainItem,
      read: async ({ checkpoint }, api) => {
        const { notes, next } = await api.get("/notes", {
          query: { from: checkpoint ?? undefined },
          returns: NotePage,
        });
        return {
          records: notes.map(({ id, version, title, sharedWith }) =>
            brainRecord(id, title, version, sharedWith)
          ),
          checkpoint: next ?? "end",
          hasMore: next !== null,
        };
      },
      content: {
        routes: ["GET /texts/{item}"],
        read: async ({ ids }, api) =>
          await Promise.all(
            ids.map(async (id) => {
              const { text } = await api.get("/texts/{item}", {
                path: { item: id },
                returns: NoteText,
              });
              return { id, content: { type: "text" as const, text } };
            })
          ),
      },
    }),
    "brain-sites": sync({
      description: "The items of each site an admin picked, as the Brain's",
      action: "sites.items.list",
      place: v.string().segment(),
      choices: siteChoices,
      record: brainItem,
      read: async ({ args: { place } }, api) => {
        let items: { id: string; title: string }[];
        try {
          ({ items } = await api.get("/sites/{site}/items", {
            path: { site: place },
            returns: Items,
          }));
        } catch (error) {
          if (
            error instanceof ToolError &&
            error.details?.code === "not_found" &&
            error.reason === "site_gone"
          ) {
            throw new ToolError("No such site", { code: "place_gone" });
          }
          throw error;
        }
        return {
          records: items.map(({ id, title }) => brainRecord(id, title)),
          checkpoint: "end",
          hasMore: false,
        };
      },
      content: {
        routes: ["GET /sites/{site}/texts/{item}"],
        read: async ({ ids, args: { place } }, api) =>
          await Promise.all(
            ids.map(async (id) => {
              const { text } = await api.get("/sites/{site}/texts/{item}", {
                path: { site: place, item: id },
                returns: NoteText,
              });
              return { id, content: { type: "text" as const, text } };
            })
          ),
      },
    }),
    "brain-folders": sync({
      description: "The items of each of the account's folders, as the Brain's",
      action: "folders.items.list",
      place: v.string().segment(),
      places: {
        routes: ["GET /folders"],
        list: async ({ cursor }, api) => {
          try {
            const { folders, next } = await api.get("/folders", {
              query: { from: cursor ?? undefined },
              returns: Folders,
            });
            return { places: folders, cursor: next };
          } catch (error) {
            if (error instanceof ToolError && error.details?.code === "gone") {
              throw new ToolError("The app no longer knows this cursor", {
                code: "restart",
              });
            }
            throw error;
          }
        },
      },
      record: brainItem,
      read: async ({ args: { place } }, api) => {
        if (place === "probe") {
          const probed = await fetch(
            `https://${samplePlacesHost}/v1/folders/inbox/items`
          );
          await probed.body?.cancel();
        }
        const { items } = await api.get("/folders/{folder}/items", {
          path: { folder: place },
          returns: Items,
        });
        return {
          records: items.map(({ id, title }) => brainRecord(id, title)),
          checkpoint: "end",
          hasMore: false,
        };
      },
      content: {
        routes: ["GET /folders/{folder}/texts/{item}"],
        read: async ({ ids, args: { place } }, api) =>
          await Promise.all(
            ids.map(async (id) => {
              const { text } = await api.get("/folders/{folder}/texts/{item}", {
                path: { folder: place, item: id },
                returns: NoteText,
              });
              return { id, content: { type: "text" as const, text } };
            })
          ),
      },
    }),
    "brain-receipts": sync({
      description: "Who read the account's messages, as the Brain's items",
      action: "receipts.list",
      record: brainItem,
      read: nothing,
    }),
    // A read that takes a place, of no places declared: no place is the
    // Brain's to read it at, so it reads nowhere (brain-places.ts).
    "brain-boards": sync({
      description: "The items of a board, as the Brain's",
      action: "boards.items.list",
      place: v.string().segment(),
      record: brainItem,
      read: nothing,
    }),
  },
});
