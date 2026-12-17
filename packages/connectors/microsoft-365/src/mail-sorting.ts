import { tool, ToolError, v } from "@grasp-os/sdk/connector";
import type { Api, Infer } from "@grasp-os/sdk/connector";

import {
  graphId,
  graphPage,
  mailbox,
  mailboxNamed,
  nextOf,
  ownNamesOf,
  positionOf,
} from "./graph.ts";
import { flagStatus, messageRoute } from "./mail.ts";

// Sorting a mailbox's mail: moving, flags and categories, on a card the
// person presses. They sort only: they mail nobody, and change nothing but
// where a message is and how it is marked, so they reach `own`. The
// mailbox is the tool's resource, as mail.ts's are, and the platform's
// mail rules hold it: a chat's agent sorts only the connection's own
// mailbox, or a shared one the company pointed it at (whose rights come
// with the pointer, `Mail.ReadWrite.Shared`).
//
// A card shows a call's args, not the email it acts on, so these tools
// take the email's sender and subject and check them against the email
// before they change it: what the person confirmed is what changes.

const moveRoute = "/users/{mailbox}/messages/{message}/move";
const folderRoute = "/users/{mailbox}/mailFolders/{folder}";
const categoriesRoute = "/users/{mailbox}/outlook/masterCategories";

/** The sender an email is from, as a card shows it. */
const from = v.string().email().max(256);

/** An email's subject, as a card shows it. */
const subject = v.string().max(1024);

const Shown = v.object({
  id: v.string(),
  subject: v.string().nullable().optional(),
  from: v
    .object({
      emailAddress: v
        .object({ address: v.string().nullable().optional() })
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
});

/**
 * Refuses the call unless the email at `path` is from `from` (in any
 * case) and has exactly `subject`, each when given.
 */
const requireShown = async (
  api: Api,
  path: { mailbox: string; message: string },
  shown: { from?: string | undefined; subject?: string | undefined }
): Promise<void> => {
  if (shown.from === undefined && shown.subject === undefined) {
    return;
  }
  const found = await api.get(messageRoute, {
    path,
    query: { $select: "id,from,subject" },
    returns: Shown,
  });
  const sender = found.from?.emailAddress?.address ?? "";
  if (
    shown.from !== undefined &&
    sender.toLowerCase() !== shown.from.toLowerCase()
  ) {
    throw new ToolError("That email isn't from the sender the card shows", {
      code: "invalid",
    });
  }
  if (shown.subject !== undefined && (found.subject ?? "") !== shown.subject) {
    throw new ToolError("That email's subject isn't the one the card shows", {
      code: "invalid",
    });
  }
};

const Folder = v.object({
  id: v.string(),
  displayName: v.string().nullable().optional(),
  parentFolderId: v.string().nullable().optional(),
});

type MailFolder = Infer<typeof Folder>;

/**
 * `inMailbox`'s folder `folder` names (a well-known name or an ID), with
 * the folder it is in unless `withParent` is false.
 */
const folderOf = async (
  api: Api,
  inMailbox: string,
  folder: string,
  withParent = true
): Promise<MailFolder> =>
  await api.get(folderRoute, {
    path: { mailbox: inMailbox, folder },
    query: {
      $select: withParent ? "id,displayName,parentFolderId" : "id,displayName",
    },
    returns: Folder,
  });

/** A folder's name as Outlook compares it: in any case, spaces aside. */
const nameOf = ({ displayName }: MailFolder): string =>
  (displayName ?? "").trim().toLowerCase();

/**
 * How many folders above the destination are read at most, to find it
 * under the mailbox's mail folders: mail is seldom sorted deeper.
 */
const parentReadLimit = 8;

const keepsNothing = () =>
  new ToolError(
    "An email is moved only to a folder that keeps it: never to Deleted Items, Junk Email or a folder in them, nor to one that can't be found among the mailbox's mail folders",
    { code: "invalid" }
  );

/**
 * Refuses `destination` unless it keeps what is moved there: a folder
 * under the mailbox's mail folders (`msgfolderroot`), but not Deleted
 * Items or Junk Email, nor a folder in them (Outlook empties those, and a
 * folder deleted in Outlook lands in Deleted Items). Its folders are read
 * upward until one right under the root, up to `parentReadLimit`: one
 * outside the mail folders (the recoverable items, purged), the root
 * itself (an email there is hidden from the person), or one not found
 * within the limit, is refused. Any read that fails refuses the move too.
 */
const requireKeeps = async (
  api: Api,
  inMailbox: string,
  destination: MailFolder
): Promise<void> => {
  const known = async (name: string) =>
    await folderOf(api, inMailbox, name, false);
  const [root, ...deleting] = await Promise.all([
    known("msgfolderroot"),
    known("deleteditems"),
    known("junkemail"),
  ]);
  const ids = new Set(deleting.map(({ id }) => id));
  const names = new Set(deleting.map(nameOf));
  let folder = destination;
  for (let read = 0; ; read += 1) {
    if (ids.has(folder.id)) {
      throw keepsNothing();
    }
    // Only a folder right under the root is ever taken. Graph may give one
    // folder's ID in more than one form, so there Deleted Items and Junk
    // Email, both right under the root, are told by name too: no two
    // folders in one parent share a name; one answered without a name
    // can't be told, so it is refused. A parent named in another form than
    // the root's fails closed.
    if (
      typeof folder.parentFolderId === "string" &&
      folder.parentFolderId === root.id
    ) {
      const name = nameOf(folder);
      if (name === "" || names.has(name)) {
        throw keepsNothing();
      }
      return;
    }
    const parent = folder.parentFolderId;
    if (typeof parent !== "string" || read === parentReadLimit) {
      throw keepsNothing();
    }
    // oxlint-disable-next-line no-await-in-loop -- each folder's parent is in the one before
    folder = await folderOf(api, inMailbox, parent);
  }
};

/** A moved message: its new ID, and the folder it is in now. */
const Moved = v.object({
  id: v.string(),
  parentFolderId: v.string().nullable().optional(),
});

/** A message's flag and categories, as Graph has them. */
const Updated = v.object({
  id: v.string(),
  flag: v
    .object({ flagStatus: v.string().nullable().optional() })
    .nullable()
    .optional(),
  categories: v.array(v.string()).nullable().optional(),
});

/** How many pages of the mailbox's categories are read at most. */
const categoryPageLimit = 10;

/**
 * Refuses any of `categories` the mailbox doesn't have in Outlook: a new
 * one would show up there as a category nobody made. Its categories are
 * read page by page up to `categoryPageLimit`; one past the last page
 * read counts as one it doesn't have, so it is refused, never made.
 */
const requireKnownCategories = async (
  api: Api,
  inMailbox: string,
  categories: readonly string[]
): Promise<void> => {
  const known = new Set<string>();
  let at: string | undefined;
  for (let read = 0; read < categoryPageLimit; read += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each page's position is in the one before
    const answer = await api.get(categoriesRoute, {
      path: { mailbox: inMailbox },
      query: { $select: "displayName", ...positionOf(at) },
      returns: graphPage(v.object({ displayName: v.string() })),
    });
    for (const { displayName } of answer.value) {
      known.add(displayName);
    }
    const following = nextOf(answer["@odata.nextLink"]);
    if (following === null) {
      break;
    }
    at = following;
  }
  if (categories.some((category) => !known.has(category))) {
    throw new ToolError(
      "This mailbox doesn't have that category in Outlook: use one it has",
      { code: "invalid" }
    );
  }
};

/**
 * Refuses a mailbox that isn't the connection's own. Its categories are its
 * mailbox settings, which a delegated token reads only for its own user
 * (`MailboxSettings.Read` has no shared form), so a shared mailbox's can't
 * be read, and none of them checked.
 */
const requireOwnMailbox = async (
  api: Api,
  inMailbox: string
): Promise<void> => {
  const own = await ownNamesOf(api);
  if (!own.has(inMailbox.toLowerCase())) {
    throw new ToolError(
      "Categories can be set only in the connection's own mailbox: Microsoft doesn't let Grasp read a shared mailbox's categories. A flag, or clearing its categories, works",
      { code: "invalid" }
    );
  }
};

/** A mailbox's mail, sorted, by name, named from their routes. */
export const mailSortingTools = {
  "users.messages.move": tool({
    description: `Moves an email in a mailbox to another of its folders (destinationId: a folder ID, or a well-known name such as archive), only to one under the mailbox's mail folders that keeps it: never to Deleted Items, Junk Email or a folder in them, which delete it. The moved email has a new ID. Give the email's sender and subject, and the folder's name, as the person sees them: they must match. ${mailboxNamed}`,
    readOnly: false,
    reach: "own",
    resource: "mailbox",
    mail: true,
    scopes: ["Mail.ReadWrite", "Mail.ReadWrite.Shared"],
    routes: [`POST ${moveRoute}`, `GET ${messageRoute}`, `GET ${folderRoute}`],
    describe: {
      title: "Move an email to another folder",
      fields: [
        { label: "Mailbox", arg: "mailbox" },
        { label: "From", arg: "from" },
        { label: "Subject", arg: "subject" },
        { label: "To folder", arg: "folderName" },
        { label: "Folder", arg: "destinationId" },
        { label: "Message", arg: "message" },
      ],
    },
    args: {
      mailbox,
      message: graphId,
      destinationId: graphId,
      from: from.optional(),
      subject: subject.optional(),
      folderName: v.string().min(1).max(256).optional(),
    },
    returns: Moved,
    handler: async (
      { api },
      { mailbox: inMailbox, message, destinationId, folderName, ...shown }
    ) => {
      await requireShown(api, { mailbox: inMailbox, message }, shown);
      // The destination is looked up in the same mailbox first, and the
      // message moved to the folder that names: a folder of another
      // mailbox is never a destination.
      const folder = await folderOf(api, inMailbox, destinationId);
      if (folderName !== undefined && folder.displayName !== folderName) {
        throw new ToolError("That folder isn't the one the card names", {
          code: "invalid",
        });
      }
      await requireKeeps(api, inMailbox, folder);
      return await api.post(moveRoute, {
        path: { mailbox: inMailbox, message },
        body: { destinationId: folder.id },
        returns: Moved,
      });
    },
  }),
  "users.messages.update": tool({
    description: `Changes an email's flag and categories in a mailbox: flags it for follow-up, marks its flag complete or clears it (flag), and sets its categories to exactly these, from the categories the mailbox already uses (an empty list clears them); categories are set only in the connection's own mailbox, never a shared one. Give the email's sender and subject as the person sees them: the email must match them. ${mailboxNamed}`,
    readOnly: false,
    reach: "own",
    resource: "mailbox",
    mail: true,
    scopes: [
      "Mail.ReadWrite",
      "Mail.ReadWrite.Shared",
      "MailboxSettings.Read",
      "User.Read",
    ],
    routes: [
      `PATCH ${messageRoute}`,
      `GET ${messageRoute}`,
      `GET ${categoriesRoute}`,
      "GET /me",
    ],
    describe: {
      title: "Flag or categorise an email",
      fields: [
        { label: "Mailbox", arg: "mailbox" },
        { label: "From", arg: "from" },
        { label: "Subject", arg: "subject" },
        { label: "Flag", arg: "flag" },
        { label: "Categories", arg: "categories" },
        { label: "Message", arg: "message" },
      ],
    },
    args: {
      mailbox,
      message: graphId,
      from,
      subject,
      flag: v.object({ flagStatus }).optional(),
      categories: v.array(v.string().min(1).max(255)).max(25).optional(),
    },
    returns: Updated,
    // It sets a flag and the whole list of categories: set again, it
    // leaves the same.
    repeatable: true,
    handler: async (
      { api },
      { mailbox: inMailbox, message, flag, categories, ...shown }
    ) => {
      if (flag === undefined && categories === undefined) {
        throw new ToolError("Invalid input: give a flag, categories or both", {
          code: "invalid",
        });
      }
      // Clearing them needs no list of what the mailbox has.
      if (categories !== undefined && categories.length > 0) {
        await requireOwnMailbox(api, inMailbox);
        await requireKnownCategories(api, inMailbox, categories);
      }
      const path = { mailbox: inMailbox, message };
      await requireShown(api, path, shown);
      return await api.patch(messageRoute, {
        path,
        body: {
          ...(flag === undefined ? {} : { flag }),
          ...(categories === undefined
            ? {}
            : { categories: [...new Set(categories)] }),
        },
        returns: Updated,
      });
    },
  }),
};
