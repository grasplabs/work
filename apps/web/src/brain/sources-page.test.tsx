// @vitest-environment happy-dom
import type { Connection, Source } from "@grasp-os/shared/brain";
import type {
  BrainMemoryShown,
  BrainStoreCursor,
} from "@grasp-os/shared/brain-memories";
import type {
  BrainLearned,
  BrainSearchPack,
  BrainSourceListed,
  BrainSourceRef,
  BrainSourcesAfter,
  BrainUploadFile,
  BrainUploadReaders,
} from "@grasp-os/shared/brain-sources";
import { uploadMaxBytes, uploadTypes } from "@grasp-os/shared/uploads";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { durations } from "@grasp-os/ui/lib/tokens.values";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useLocation,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { formatDate, formatDateTime } from "../format.ts";
import { PageWithPanel } from "../frame/page-panel.tsx";
import { SourcesPage } from "./sources-page.tsx";
import { searchOf, sourcesSearchOf, viewOf } from "./sources-view.ts";

// The Brain's Sources page, against core's `brainSources` as the page
// reaches it over RPC, faked: the sources core lists, a page at a time,
// one opened at its newest version and then an older one, among the
// Brain's own sources, newest first, each of which opens its own page;
// search shows recall's pack as core gives it, in its order, with what it
// didn't find and that it was cut short, and opens a result's source at
// its version; each connection says how it feeds the Brain; a refusal is
// said; a file uploads for the readers chosen, and an upload's panel
// offers what core says the person may do to it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const handbook: BrainSourceRef = { producer: "upload", id: "u-1" };
const minutes: BrainSourceRef = { producer: "chat", id: "c-1" };
const older: BrainSourceRef = { producer: "run", id: "r-1" };
const uploaded: BrainSourceRef = { producer: "upload", id: "u-2" };
const shared: BrainSourceRef = { producer: "upload", id: "u-3" };
/** A shared upload for a team since deleted, which the admin may not read. */
const unnamed: BrainSourceRef = { producer: "upload", id: "u-4" };

/** The teams the person is in. */
const teams = [{ id: "t-1", name: "Finance" }];

/** When each listed source was added. */
const addedAt = "2026-11-10T09:00:00.000Z";

const listed = (
  source: BrainSourceRef,
  firstLine: string,
  versions = 1,
  personal = false
): BrainSourceListed => ({
  source,
  version: versions,
  addedAt,
  firstLine,
  personal,
  versions,
});

/** When the source read through a connection was last read. */
const lastReadAt = "2026-11-12T10:00:00.000Z";

/** A record agents read through a shared connection an admin opened to the person. */
const deal: BrainSourceRef = { producer: "connected", id: "conn-1/0/abc" };

const texts: Record<string, string> = {
  "conn-1/0/abc@1": "Deal Rotterdam warehouse",
  "u-1@2": "Handbook\nInvoices are paid on Fridays.",
  "u-1@1": "Handbook draft\nInvoices are paid monthly.",
  "c-1@1": "Board minutes",
  "run-1@1": "Workflow run completed.\n\nInvoice ready",
  "u-8@1": "Pricing sheet",
};

/** An upload past the shelf's first page, read by its link alone. */
const pricing: BrainSourceRef = { producer: "upload", id: "u-8" };
/** An upload the person may not read, or that core hasn't: no version is theirs. */
const foreign: BrainSourceRef = { producer: "upload", id: "u-9" };

const pack: BrainSearchPack = {
  items: [
    {
      source: handbook,
      version: 1,
      position: 0,
      text: "Invoices are paid monthly.",
      whole: true,
      found: "exact",
    },
    {
      source: minutes,
      version: 1,
      position: 0,
      text: "Board minutes",
      whole: false,
      found: "meaning",
    },
  ],
  memories: [
    {
      store: "own",
      id: "m-1",
      statement: "I pay invoices on Fridays",
      quote: "pay them on Fridays",
      context: {
        position: 0,
        text: "Remember: I pay them on Fridays, always.",
      },
      source: null,
      said: "you",
      confirmed: false,
      contested: false,
      found: "words",
    },
    {
      store: "shared",
      id: "m-2",
      statement: "Invoices are paid on Fridays",
      quote: null,
      context: null,
      source: { source: handbook, version: 2 },
      said: "outside",
      confirmed: true,
      contested: true,
      found: "entities",
    },
    {
      store: "shared",
      id: "m-3",
      statement: "Invoices over 10,000 need a second approval",
      quote: null,
      context: null,
      source: null,
      said: "system",
      confirmed: false,
      contested: false,
      found: "words",
    },
  ],
  notFound: ["refunds", "INV-7"],
  truncated: true,
};

/** A question only memories answer: its pack holds no passage. */
const remembered = "fridays";

/** Lets every pending read settle. */
const settle = async (): Promise<void> => {
  await act(async () => {
    for (let tick = 0; tick < 8; tick += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one tick after another
      await Promise.resolve();
    }
  });
};

/** How the faked core answers. */
interface Faked {
  /** Refuses every call with this. */
  refusal?: string;
  /** Shows the page as an admin's. */
  admin?: boolean;
  /**
   * What the person's Delete of the handbook does, as core says: `erase`
   * by default; `remove` for its uploader, it being shared; null for a
   * reader who may not delete it, who may add no version either.
   */
  handbookDeletes?: "erase" | "remove" | null;
  /** Holds each search until it settles. */
  searched?: (question: string) => Promise<boolean>;
  /** Holds each read of a source's first version until it settles. */
  firstRead?: Promise<boolean>;
  /** Lists no source at all. */
  empty?: boolean;
  /** The first page holds nothing only the person may read. */
  othersOnly?: boolean;
  /** Refuses uploads, and reading what may be done to one, with this. */
  uploadRefusal?: string;
  /** Holds each upload until it settles. */
  uploading?: Promise<boolean>;
  /** Holds each later page of the list until it settles. */
  laterPage?: Promise<boolean>;
  /** Holds each reading of the list after the first until it settles. */
  relisting?: Promise<boolean>;
  /** Refuses the first upload with this coded error, as core refuses one. */
  firstUploadRefused?: { code: string; message: string };
  /** Holds each new version until it settles. */
  versioning?: Promise<boolean>;
  /** Holds each delete until it settles. */
  deleting?: Promise<boolean>;
  /** Deletes, then answers not found: a delete done before, its answer lost. */
  deleteAnswerLost?: boolean;
  /** Refuses the first new version with this, as a lost answer would. */
  firstVersionRefused?: string;
  /** A shared connection keeps records the person may read, and search finds one. */
  kept?: boolean;
  /**
   * What the Brain learned from each version (`<id>@<version>`, and
   * `#<cursor's memory>` for a page after the first), as core answers:
   * none (null) for any other; a string is a refusal.
   */
  learned?: Record<string, BrainLearned | null | string>;
  /** The Brain's own sources, as `brain.read` gives them. */
  sources?: Source[];
  /** Refuses reading a source's versions with this, as core refuses one. */
  versionsRefusal?: string;
  /** The window's width, the page's card as the frame lays it there: 1440 unless said. */
  window?: number;
  /** The address the page opens at: the shelf unless said. */
  at?: string;
}

/** What watches the card's size: told as a test resizes the window. */
const watchers = new Set<() => void>();

/** A ResizeObserver this test tells, as the browser's would be told. */
class Watching {
  readonly #told: () => void;
  constructor(told: () => void) {
    this.#told = told;
  }
  observe() {
    watchers.add(this.#told);
  }
  disconnect() {
    watchers.delete(this.#told);
  }
}

/**
 * A window `across`, and the card the frame reads to seat the page's panel:
 * the whole window under 1024px, where the sidebar is a sheet, else beside
 * it, or `card` across when a chat docked beside the page narrows it.
 */
const windowOf = (
  across: number,
  card = across < 1024 ? across : across - 252
) => {
  vi.stubGlobal("innerWidth", across);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ width: card, height: 800 })
  );
};

/** The chat docked beside the page on a laptop's window: the card 766px across. */
const DOCKED = [1440, 766] as const;

/** The window made `across` wide under the drawn page, its card `card`, as docking the chat or turning a tablet does. */
const resizedTo = async (across: number, card?: number): Promise<void> => {
  windowOf(across, card);
  await act(async () => {
    for (const told of watchers) {
      told();
    }
    await Promise.resolve();
  });
  await settle();
};

/** Whether the shelf is out of reach, the opened source in its place. */
const shelfAway = () =>
  document.querySelector("h1")?.closest("[inert]") !== null;

/** The opened source's panel, if any: none as it closes, on its way out. */
const openedPanel = (): Element | null => {
  const opened = document.querySelector("[data-slot=side-panel]");
  return opened?.closest("[inert]") === null ? opened : null;
};

/** Where the opened source stands: beside the page, in the card in the shelf's place, in a sheet over it, or nowhere. */
const placed = (): "beside" | "card" | "sheet" | "none" => {
  const opened = openedPanel();
  if (opened === null) {
    return "none";
  }
  if (opened.closest("[data-slot=app-shell-page-panel]") !== null) {
    return "beside";
  }
  if (opened.closest("[data-slot=app-shell-page-in-card]") !== null) {
    return "card";
  }
  return opened.closest('[role="dialog"]') === null ? "none" : "sheet";
};

/**
 * What a blocked control says as keyboard focus reaches it: the words of
 * the tooltip it opens, and its description, read from `aria-describedby`.
 */
const whyOf = async (
  control: Element | null | undefined
): Promise<{ tooltip: string; described: string } | undefined> => {
  if (!(control instanceof HTMLElement)) {
    return undefined;
  }
  await act(async () => {
    // A key first, so the focus is a keyboard's, which opens a tooltip.
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true })
    );
    control.focus();
    await Promise.resolve();
  });
  await settle();
  const described = (control.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter((id) => id !== "")
    .map((id) => document.querySelector(`#${id}`)?.textContent ?? "")
    .join(" ");
  const tooltip =
    document.querySelector('[role="tooltip"][data-open]')?.textContent ?? "";
  return { tooltip, described };
};

/** A question nothing the person may read holds: its pack is empty. */
const unmatched = "zeppelin";

/** The Memories page, as far as a link to it goes: where it was asked to open. */
const MemoriesStandIn = () => {
  const { searchStr } = useLocation();
  return <p>Memories page {searchStr}</p>;
};

/** A refusal core meant, with its code, as core sends one (no code: core out of reach). */
const refusedBy = (message: string): Error =>
  Object.assign(new Error(message), { code: "auth.forbidden" });

/** The page at the address the route reads, its view kept there as the app's route keeps it. */
const SourcesAt = ({
  admin,
  connections,
  sources,
}: {
  admin: boolean;
  connections: Connection[];
  sources: Source[];
}) => {
  const navigate = useNavigate();
  const search: Record<string, unknown> = useSearch({ strict: false });
  return (
    <SourcesPage
      admin={admin}
      connections={connections}
      onView={(view, replace) => {
        void navigate({
          to: "/brain/sources",
          search: searchOf(view),
          ...(replace === true ? { replace } : {}),
        });
      }}
      sources={sources}
      teams={teams}
      view={viewOf(search)}
    />
  );
};

/** Shows the page on a faked core, answering as `faked` says. */
const shown = async (
  connections: Connection[],
  {
    refusal,
    searched,
    firstRead,
    empty = false,
    othersOnly = false,
    uploadRefusal,
    uploading,
    laterPage,
    relisting,
    firstUploadRefused,
    versioning,
    deleting,
    admin = false,
    handbookDeletes = "erase",
    deleteAnswerLost = false,
    firstVersionRefused,
    kept = false,
    learned = {},
    sources = [],
    versionsRefusal,
    window: across = 1440,
    at = "/brain/sources",
  }: Faked = {}
) => {
  windowOf(across);
  vi.stubGlobal("ResizeObserver", Watching);
  const calls: string[] = [];
  /** The upload id each upload was sent with, in order. */
  const uploadIds: string[] = [];
  /** The version id each new version was sent with, in order. */
  const versionIds: string[] = [];
  let saved = true;
  const brainSources = {
    runBookmark: async (id: string, mark?: boolean) => {
      await Promise.resolve();
      saved = mark ?? saved;
      calls.push(`bookmark ${id} ${String(saved)}`);
      return { version: 1, saved };
    },
    list: async (after?: BrainSourcesAfter, savedOnly = false) => {
      if (savedOnly) {
        return {
          sources: saved
            ? [
                listed(
                  { producer: "run", id: "run-1" },
                  "Invoice ready",
                  1,
                  true
                ),
              ]
            : [],
          next: null,
        };
      }
      await Promise.resolve();
      calls.push(
        `list${after === undefined ? "" : ` after ${after.source.id}`}`
      );
      if (refusal !== undefined) {
        throw refusedBy(refusal);
      }
      if (empty) {
        return { sources: [], next: null };
      }
      if (after !== undefined) {
        await (laterPage ?? Promise.resolve());
      } else if (calls.filter((call) => call === "list").length > 1) {
        await (relisting ?? Promise.resolve());
      }
      return after === undefined
        ? {
            // An upload deleted is no longer listed.
            sources: [
              listed(handbook, "Handbook", 2, true),
              listed(minutes, "Board minutes"),
            ].filter(
              ({ source }) =>
                !calls.includes(`deleteUpload ${source.id}`) &&
                !(othersOnly && source === handbook)
            ),
            next: { addedAt: "2026-11-10T09:00:00.000Z", source: minutes },
          }
        : {
            // Read through a connection: core says when it was last read.
            sources: [{ ...listed(older, ""), readAt: lastReadAt }],
            next: null,
          };
    },
    versions: async (source: BrainSourceRef) => {
      await Promise.resolve();
      calls.push(`versions ${source.id}`);
      if (versionsRefusal !== undefined) {
        throw refusedBy(versionsRefusal);
      }
      const all: Record<string, { version: number; addedAt: string }[]> = {
        [handbook.id]: [
          { version: 2, addedAt: "2026-11-10T09:00:00.000Z" },
          { version: 1, addedAt: "2026-11-09T09:00:00.000Z" },
        ],
        [foreign.id]: [],
      };
      return {
        versions: all[source.id] ?? [
          { version: 1, addedAt: "2026-11-10T09:00:00.000Z" },
        ],
        before: null,
      };
    },
    read: async (source: BrainSourceRef, version: number) => {
      await Promise.resolve();
      calls.push(`read ${source.id}@${version}`);
      if (version === 1) {
        await (firstRead ?? Promise.resolve(true));
      }
      const text = texts[`${source.id}@${version}`];
      return text === undefined
        ? null
        : { source, version, addedAt: "2026-11-10T09:00:00.000Z", text };
    },
    learned: async (
      source: BrainSourceRef,
      version: number,
      next?: BrainStoreCursor | null
    ) => {
      await Promise.resolve();
      const after =
        next === undefined || next === null ? "" : `#${String(next.memory)}`;
      const answer = learned[`${source.id}@${version}${after}`] ?? null;
      if (typeof answer === "string") {
        throw refusedBy(answer);
      }
      return answer;
    },
    search: async (question: string) => {
      calls.push(`search ${question}`);
      await searched?.(question);
      if (question === unmatched) {
        return {
          items: [],
          memories: [],
          notFound: [unmatched],
          truncated: false,
        };
      }
      if (kept) {
        return {
          ...pack,
          memories: [],
          items: [
            {
              source: deal,
              version: 1,
              position: 0,
              text: "Deal Rotterdam warehouse",
              whole: true,
              found: "words" as const,
            },
          ],
        };
      }
      return question === remembered ? { ...pack, items: [] } : pack;
    },
    connections: async () => {
      await Promise.resolve();
      return kept
        ? [
            {
              connectionId: "conn-1",
              name: "HubSpot",
              account: "sales@acme.test",
              records: 3,
              lastReadAt: "2026-11-12T10:00:00.000Z",
            },
          ]
        : [];
    },
    upload: async (
      file: BrainUploadFile,
      readers: BrainUploadReaders,
      uploadId: string
    ) => {
      uploadIds.push(uploadId);
      await (uploading ?? Promise.resolve());
      if (uploadRefusal !== undefined) {
        throw new Error(uploadRefusal);
      }
      if (firstUploadRefused !== undefined && uploadIds.length === 1) {
        throw Object.assign(new Error(firstUploadRefused.message), {
          code: firstUploadRefused.code,
        });
      }
      const team = readers.kind === "team" ? ` ${readers.teamId}` : "";
      calls.push(
        `upload ${file.name} (${file.bytes.byteLength} bytes) for ${readers.kind}${team}${file.extractMemories === true ? " with memories" : ""}`
      );
      return { source: uploaded, version: 1 };
    },
    uploadVersion: async (
      uploadId: string,
      file: BrainUploadFile,
      versionId: string
    ) => {
      versionIds.push(versionId);
      await (versioning ?? Promise.resolve());
      if (firstVersionRefused !== undefined && versionIds.length === 1) {
        throw new Error(firstVersionRefused);
      }
      calls.push(
        `uploadVersion ${uploadId} ${file.name}${file.extractMemories === true ? " with memories" : ""}`
      );
      return { source: handbook, version: 3 };
    },
    // The handbook is the person's upload, for a team of theirs.
    uploadOf: async (uploadId: string) => {
      await Promise.resolve();
      if (uploadRefusal !== undefined) {
        throw refusedBy(uploadRefusal);
      }
      return uploadId === handbook.id
        ? {
            source: handbook,
            readers: { kind: "team" as const, teamId: "t-1" },
            mayAddVersion: handbookDeletes !== null,
            deletes: handbookDeletes,
          }
        : null;
    },
    // One upload shared with a team: what an admin's listing shows.
    sharedUploads: async () => {
      await Promise.resolve();
      calls.push("sharedUploads");
      // One the admin may read, by name; one for a team since deleted
      // that they weren't in, without it.
      const uploads = [
        {
          source: shared,
          name: "Payroll.vtt",
          readers: { kind: "team" as const, teamId: "t-2" },
          teamName: "Payroll",
          uploaderName: "Ada",
          uploadedAt: "2026-11-10T09:00:00.000Z",
          removedAt: null,
        },
        {
          source: unnamed,
          name: null,
          readers: { kind: "team" as const, teamId: "t-3" },
          teamName: null,
          uploaderName: "Grace",
          uploadedAt: "2026-11-09T09:00:00.000Z",
          // Removed by its uploader: no name, and still listed to erase.
          removedAt: "2026-11-11T09:00:00.000Z",
        },
      ];
      return {
        uploads: uploads.filter(
          ({ source }) => !calls.includes(`deleteUpload ${source.id}`)
        ),
        next: null,
      };
    },
    deleteUpload: async (uploadId: string) => {
      await (deleting ?? Promise.resolve());
      calls.push(`deleteUpload ${uploadId}`);
      if (deleteAnswerLost) {
        throw Object.assign(
          new Error("This upload no longer exists, or you can't see it."),
          { code: "brain.upload_not_found" }
        );
      }
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: { brainSources: typeof brainSources }) => Promise<T>
    ): Promise<T> => await action({ brainSources }),
  };
  // The app's frame, which seats a page's panel beside it or in a sheet.
  const rootRoute = createRootRoute({
    component: () => (
      <SidebarProvider>
        <PageWithPanel>
          <Outlet />
        </PageWithPanel>
      </SidebarProvider>
    ),
  });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/brain/sources",
    validateSearch: sourcesSearchOf,
    component: () => (
      <SourcesAt admin={admin} connections={connections} sources={sources} />
    ),
  });
  const memoriesPage = createRoute({
    getParentRoute: () => rootRoute,
    path: "/brain/memories",
    component: MemoriesStandIn,
  });
  const note = createRoute({
    getParentRoute: () => rootRoute,
    path: "/brain/$noteId",
    component: () => <p>A note</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page, memoriesPage, note]),
    history: createMemoryHistory({ initialEntries: [at] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  await settle();
  return { calls, uploadIds, versionIds, router };
};

/** Chooses `file` in `picker`. */
const pick = async (picker: HTMLInputElement, file: File): Promise<void> => {
  await act(async () => {
    Object.defineProperty(picker, "files", {
      configurable: true,
      value: [file],
    });
    picker.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
};

/** Sends `form`. */
const submitted = async (form: HTMLFormElement): Promise<void> => {
  await act(async () => {
    form.requestSubmit();
    await Promise.resolve();
  });
  await settle();
};

/** The upload's dialog, while it is open. */
const uploadDialog = (): Element | null =>
  document.querySelector('[role="dialog"]');

/** The text of the upload's dialog, or nothing while it is closed. */
const uploadText = (): string => uploadDialog()?.textContent ?? "";

/** Presses the upload's dialog's Upload. */
const uploadPressed = async (): Promise<void> => {
  const upload = [...(uploadDialog()?.querySelectorAll("button") ?? [])].find(
    (each) => each.textContent.trim().startsWith("Upload")
  );
  if (upload === undefined) {
    throw new TypeError("No Upload in the upload's dialog");
  }
  await act(async () => {
    upload.click();
    await Promise.resolve();
  });
  await settle();
};

/** Opens the upload's dialog by the page head's Import files, unless it is open. */
const openUpload = async (): Promise<void> => {
  if (uploadDialog() !== null) {
    return;
  }
  const trigger = [
    ...document.querySelectorAll<HTMLButtonElement>(
      'button[aria-haspopup="dialog"]'
    ),
  ].find((each) => each.textContent.trim() === "Import files");
  if (trigger === undefined) {
    throw new TypeError("No Import files in the page's head");
  }
  await act(async () => {
    trigger.click();
    await Promise.resolve();
  });
  await settle();
};

/** Closes the upload's dialog by its Cancel. */
const cancelUpload = async (): Promise<void> => {
  const cancel = [...(uploadDialog()?.querySelectorAll("button") ?? [])].find(
    (each) => each.textContent.trim().startsWith("Cancel")
  );
  if (cancel === undefined) {
    throw new TypeError("No Cancel in the upload's dialog");
  }
  await act(async () => {
    cancel.click();
    await Promise.resolve();
  });
  await settle();
};

/** The upload's file picker as it stands, in its dialog: it starts afresh each time the dialog opens. */
const uploadPicker = (): HTMLInputElement => {
  const picker = [...(uploadDialog()?.querySelectorAll("input") ?? [])].find(
    (input) => input.type === "file"
  );
  if (!picker) {
    throw new TypeError("No upload picker");
  }
  return picker;
};

/** Who may read the upload: each card's radio, by the title it is labelled with. */
const readerCards = (): { title: string; radio: HTMLInputElement }[] =>
  [
    ...(uploadDialog()?.querySelectorAll<HTMLInputElement>(
      'input[type="radio"]'
    ) ?? []),
  ].map((radio) => ({
    title:
      document.querySelector(
        `[id="${radio.getAttribute("aria-labelledby") ?? ""}"]`
      )?.textContent ?? "",
    radio,
  }));

/** Chooses the readers card titled `title`. */
const chooseReaders = async (title: string): Promise<void> => {
  const card = readerCards().find((each) => each.title === title);
  if (card === undefined) {
    throw new TypeError(`No readers card ${title}`);
  }
  await act(async () => {
    card.radio.click();
    await Promise.resolve();
  });
  await settle();
};

/** The files listed to upload, as their rows read. */
const queuedFiles = (): {
  name: string | null;
  text: string;
  format: string | null;
}[] =>
  [
    ...(uploadDialog()?.querySelectorAll('[aria-label="Files to upload"] li') ??
      []),
  ].map((row) => ({
    name: row.querySelector("[title]")?.getAttribute("title") ?? null,
    text: row.textContent,
    format:
      row.querySelector<HTMLElement>("[data-format]")?.dataset.format ?? null,
  }));

/** A file item of a drop, a folder's if `isDirectory`. */
const fileItem = (file: File, isDirectory: boolean) => ({
  kind: "file",
  getAsFile: () => file,
  webkitGetAsEntry: () => ({ isDirectory }),
});

/**
 * What a drop of `files` carries, as a browser hands it on: each a file
 * item, a folder one too (named like a file, its entry a directory's),
 * and any dragged text as a string item beside them.
 */
const transferOf = (
  files: File[],
  {
    folders = [],
    strings = [],
  }: { folders?: string[]; strings?: string[] } = {}
) => ({
  files: [...files, ...folders.map((name) => new File([], name))],
  items: [
    ...files.map((file) => fileItem(file, false)),
    ...folders.map((name) => fileItem(new File([], name), true)),
    ...strings.map(() => ({
      kind: "string",
      getAsFile: () => null,
      webkitGetAsEntry: () => null,
    })),
  ],
  types: ["Files", ...(strings.length > 0 ? ["text/plain"] : [])],
  dropEffect: "none",
});

/** Drops `files` on the upload's dropzone, as a drag from the desktop does, with what else `more` adds. */
const dropped = async (
  files: File[],
  more?: Parameters<typeof transferOf>[1]
): Promise<void> => {
  const zone = [...(uploadDialog()?.querySelectorAll("button") ?? [])].find(
    (each) => each.textContent.includes("Drop")
  );
  if (zone === undefined) {
    throw new TypeError("No dropzone in the upload's dialog");
  }
  const dataTransfer = transferOf(files, more);
  await act(async () => {
    for (const type of ["dragenter", "dragover", "drop"]) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
      zone.dispatchEvent(event);
    }
    await Promise.resolve();
  });
  await settle();
};

/** The page's text as a person sees it: nothing hidden, such as a closed panel. */
const visibleText = (): string => {
  const copy = document.body.cloneNode(true);
  if (!(copy instanceof Element)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll("[hidden]")) {
    hidden.remove();
  }
  return copy.textContent;
};

/** The opened upload's new version picker and its form. */
const versionFormOf = () => {
  const picker = [...document.querySelectorAll("input")].find(
    (input) =>
      input.type === "file" && input.closest("[data-slot=side-panel]") !== null
  );
  const form = picker?.closest("form");
  if (!(picker && form)) {
    throw new TypeError("No new version form");
  }
  return { picker, form };
};

/** A file whose size the browser reports as `size`, its bytes never read. */
const fileSized = (name: string, size: number): File => {
  const file = new File(["WEBVTT"], name, { type: "text/vtt" });
  Object.defineProperty(file, "size", { value: size });
  file.arrayBuffer = () => {
    throw new Error("Read a file past the limit");
  };
  return file;
};

/** The button a screen reader names `label`. */
const labelled = (label: string): HTMLButtonElement | null =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

/** A turn of the event loop, as a timer of 0 ms waits. */
const settleTurn = async (): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  setTimeout(resolve, 0);
  await promise;
};

/** The opened source's button whose words are `label`. */
const sidePanelButton = (label: string): HTMLButtonElement | undefined =>
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      "[data-slot=side-panel] button"
    ),
  ].find((each) => each.textContent.trim() === label);

/** Whether the opened source's Upload new version says it is at work. */
const uploading = () =>
  sidePanelButton("Upload new version")?.getAttribute("aria-busy");

/** Presses the button whose text starts with `label`. */
const press = async (label: string): Promise<void> => {
  const button = [...document.querySelectorAll("button")].find((each) =>
    each.textContent.startsWith(label)
  );
  if (!button) {
    throw new TypeError(`No button ${label}`);
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
  await settle();
};

/**
 * Presses the open alert dialog's answer that says `label`. Its words come
 * first: the library's action button also holds its working and failed words.
 */
const answer = async (label: string): Promise<void> => {
  const found = [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[role="alertdialog"] button'
    ),
  ].find((each) => each.textContent.trim().startsWith(label));
  if (found === undefined) {
    throw new TypeError(`No answer ${label}`);
  }
  await act(async () => {
    found.click();
    await Promise.resolve();
  });
  await settle();
};

/** Opens the admin's shared uploads, from the page's "…". */
const openSharedUploads = async (): Promise<void> => {
  const more = document.querySelector<HTMLElement>(
    '[aria-label="More, sources"]'
  );
  if (more === null) {
    throw new TypeError("No More, sources");
  }
  await act(async () => {
    more.click();
    await Promise.resolve();
  });
  const item = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find((each) => each.textContent.trim() === "Manage shared uploads…");
  if (item === undefined) {
    throw new TypeError("No Manage shared uploads…");
  }
  await act(async () => {
    item.click();
    await Promise.resolve();
  });
  await settle();
};

/** The text of the open Shared uploads dialog. */
const sharedUploads = (): string =>
  [...document.querySelectorAll('[role="dialog"]')].find((each) =>
    each.textContent.startsWith("Shared uploads")
  )?.textContent ?? "";

/** Searches for `question`, asked with the box's Search button. */
const search = async (question: string): Promise<void> => {
  const box = document.querySelector("input");
  const asks = [
    ...document.querySelectorAll<HTMLButtonElement>("form button[type=submit]"),
  ].find((each) => each.textContent === "Search");
  if (!box || !asks) {
    throw new TypeError("No search box");
  }
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(box, question);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await act(async () => {
    asks.click();
    await Promise.resolve();
  });
  await settle();
};

/** The text of the opened source's panel. */
const panel = (): string => openedPanel()?.textContent ?? "";

/** The open-version action of the search result whose source is titled `title`. */
const resultButton = (title: string): HTMLButtonElement | null | undefined =>
  [...document.querySelectorAll("[data-slot=item]")]
    .find((each) => each.textContent.startsWith(title))
    ?.querySelector("button");

/** Opens the search result whose source is titled `title`, by its open-version action. */
const openResult = async (title: string): Promise<void> => {
  const button = [...document.querySelectorAll("[data-slot=item]")]
    .find((each) => each.textContent.startsWith(title))
    ?.querySelector("button");
  if (!button) {
    throw new TypeError(`No result ${title}`);
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
  await settle();
};

/** Follows the link whose text starts with `label`. */
const follow = async (label: string): Promise<void> => {
  const link = [...document.querySelectorAll("a")].find((each) =>
    each.textContent.startsWith(label)
  );
  if (!link) {
    throw new TypeError(`No link ${label}`);
  }
  await act(async () => {
    link.click();
    await Promise.resolve();
  });
  await settle();
};

/** The text of the section whose heading is `heading`, as it is or counted, as a library list's is ("Results · 2"). */
const section = (heading: string): string =>
  [...document.querySelectorAll("section[aria-labelledby]")].find((each) => {
    const said = document.querySelector(
      `[id="${each.getAttribute("aria-labelledby")}"]`
    )?.textContent;
    return said === heading || said?.startsWith(`${heading} · `) === true;
  })?.textContent ?? "";

/** A memory as core shows one, about entity `about`. */
const memoryShown = (
  id: string,
  statement: string,
  about: string,
  contested = false
): BrainMemoryShown => ({
  store: "shared",
  id,
  about,
  attribute: null,
  object: null,
  value: null,
  type: "fact",
  statement,
  quote: null,
  source: { source: handbook, version: 2 },
  yours: false,
  learnedAt: "2026-11-10T09:00:00.000Z",
  endedAt: null,
  confirmed: null,
  validFrom: null,
  validUntil: null,
  contested,
});

/**
 * What the handbook's second version taught the Brain: a rule it added,
 * which another source disagrees with, about an entity first seen there;
 * and the first version's rule it replaced, about one seen before.
 */
const handbookLearned: BrainLearned = {
  memories: [
    {
      part: "added",
      memory: {
        ...memoryShown("m-a", "Invoices are paid on Fridays", "e-1", true),
        // Owned by Ada, whom the Brain first saw here too.
        attribute: "owner",
        object: { id: "e-3", name: "Ada" },
      },
      rivals: [
        {
          ...memoryShown("m-r", "Invoices are paid on Mondays", "e-1"),
          // Another source names Grace as the owner.
          attribute: "owner",
          object: { id: "e-4", name: "Grace" },
        },
      ],
      moreRivals: true,
    },
    {
      part: "ended",
      memory: memoryShown("m-b", "Invoices are paid monthly", "e-2"),
      rivals: [],
      moreRivals: false,
    },
    // The handbook's current text no longer says it, and nothing replaced it.
    {
      part: "out",
      memory: memoryShown("m-o", "Invoices are checked by hand", "e-2"),
      rivals: [],
      moreRivals: false,
    },
  ],
  entities: [
    {
      entity: { store: "shared", id: "e-1" },
      kind: "routine",
      name: "Paying invoices",
      unreadable: false,
      borrowed: false,
      firstSeen: true,
    },
    {
      entity: { store: "shared", id: "e-3" },
      kind: "person",
      name: "Ada Lovelace",
      unreadable: false,
      borrowed: false,
      firstSeen: true,
    },
    {
      entity: { store: "shared", id: "e-4" },
      kind: "person",
      name: "Grace Hopper",
      unreadable: false,
      borrowed: false,
      firstSeen: false,
    },
    {
      entity: { store: "shared", id: "e-2" },
      kind: "term",
      name: "Invoice",
      unreadable: false,
      borrowed: false,
      firstSeen: false,
    },
  ],
  next: null,
};

/** The text of the section of what the Brain learned, or none. */
const learnedSection = (): string | undefined =>
  [...document.querySelectorAll("section[aria-labelledby]")].find(
    (each) =>
      document.querySelector(`[id="${each.getAttribute("aria-labelledby")}"]`)
        ?.textContent === "What the Brain learned from this version"
  )?.textContent;

// The dialog closes once a file is uploaded, and its picker starts
// afresh when it opens again: each choice finds it anew.
const choose = async (name: string) => {
  await openUpload();
  await pick(uploadPicker(), new File(["WEBVTT"], name, { type: "text/vtt" }));
};

const submit = async () => {
  await uploadPressed();
};

const pressMore = async () => {
  const more = [
    ...document.querySelectorAll<HTMLButtonElement>("section button"),
  ].find(
    (each) =>
      each.textContent === "Show more" &&
      each.closest("[data-slot=side-panel]") !== null
  );
  await act(async () => {
    more?.click();
    await Promise.resolve();
  });
  await settle();
  return more !== undefined;
};

describe(SourcesPage, () => {
  beforeEach(() => {
    // Core's route of the person's own export, at the page's foot
    // (own-export.tsx, its own tests): none started.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => await Promise.resolve(Response.json({ export: null })))
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    watchers.clear();
  });

  it("lists the sources core gives a page at a time, says when one read through a connection was last read, and opens one at its newest version, then an older one", async () => {
    const { calls } = await shown([]);
    await press("Show more");
    const listedText = document.body.textContent;
    await press("Handbook");
    const newest = panel();
    await press("Version 1");
    const oldest = panel();

    expect({
      listed: [
        "Handbook",
        "Board minutes",
        "No first line",
        "2 versions",
        "Only you",
      ].map((text) => listedText.includes(text)),
      moreGone: listedText.includes("Show more"),
      // Once, for the one source core gave a read time, as the day only.
      lastRead: [
        listedText.split(`Last read ${formatDate(lastReadAt)}`).length,
        listedText.includes(formatDateTime(lastReadAt)),
      ],
      // Each row says the day it was added, without the time.
      added: [formatDate(addedAt), formatDateTime(addedAt)].map((text) =>
        listedText.includes(text)
      ),
      newest: newest.includes("Invoices are paid on Fridays."),
      oldest: oldest.includes("Invoices are paid monthly."),
      calls,
    }).toStrictEqual({
      listed: [true, true, true, true, true],
      moreGone: false,
      lastRead: [2, false],
      added: [true, false],
      newest: true,
      oldest: true,
      calls: [
        "list",
        "list after c-1",
        "versions u-1",
        "read u-1@2",
        "read u-1@1",
      ],
    });
  });

  it("drops a pending page after visiting Saved results and returning to a fresh first page", async () => {
    const later = Promise.withResolvers<boolean>();
    const { router } = await shown([], { laterPage: later.promise });
    await press("Show more");
    await act(async () => {
      await router.navigate({
        to: "/brain/sources",
        search: { scope: "saved" },
      });
    });
    await settle();
    expect(document.body.textContent).toContain("Invoice ready");
    await act(async () => {
      await router.navigate({ to: "/brain/sources", search: {} });
    });
    await settle();
    await act(async () => {
      later.resolve(true);
      await later.promise;
    });
    await settle();
    expect(document.body.textContent).not.toContain("No first line");
    await press("Show more");
    expect(document.body.textContent).toContain("No first line");
  });

  it("drops a later page asked for before an upload read the list again", async () => {
    const later = Promise.withResolvers<boolean>();
    await shown([], { laterPage: later.promise });
    await press("Show more");
    await openUpload();
    await pick(
      uploadPicker(),
      new File(["WEBVTT"], "notes.vtt", { type: "text/vtt" })
    );
    await uploadPressed();
    await settle();
    await act(async () => {
      later.resolve(true);
      await Promise.resolve();
    });
    await settle();
    const listedText = document.body.textContent;

    // The page belonged to the list before the upload: the list read since stands.
    expect({
      older: listedText.includes("No first line"),
      more: listedText.includes("Show more"),
    }).toStrictEqual({ older: false, more: true });
  });

  it("opens a source beside the page, outside its scroll, and on closing it gives focus back to its card, the list as it was", async () => {
    await shown([]);
    await press("Show more");
    // A card at the shelf's end, under the page's scroll.
    await press("No first line");
    const beside = document.querySelector(
      "[data-slot=app-shell-page-panel] [data-slot=side-panel]"
    );
    const page = document.querySelector("main, h1")?.parentElement;
    const opened = panel();
    const close = document.querySelector<HTMLButtonElement>(
      '[data-slot=side-panel] button[aria-label="Close"]'
    );
    await act(async () => {
      close?.click();
      await Promise.resolve();
    });
    await settle();

    expect({
      opened: opened.includes("Workflow run"),
      // In the frame's panel beside the page, not in the page's column.
      beside: beside !== null && page?.contains(beside) === false,
      closed: panel(),
      focus: document.activeElement?.textContent,
      listed: section("Sources you may read").includes("Handbook"),
    }).toStrictEqual({
      opened: true,
      beside: true,
      closed: "",
      focus: "No first line",
      listed: true,
    });
  });

  it("opens a source a link names in a sheet as a phone opens it, closed by the sheet's button or Escape, focus back on the page", async () => {
    const { router } = await shown([], {
      window: 390,
      at: "/brain/sources?producer=upload&id=u-1",
    });
    const linked = {
      placed: placed(),
      text: panel().includes("Invoices are paid on Fridays."),
    };
    const closeButton = document.querySelector<HTMLButtonElement>(
      "[data-slot=sheet-close]"
    );
    await act(async () => {
      closeButton?.click();
      await Promise.resolve();
    });
    await settle();
    // Opened by a link, it gives focus to its card on the shelf.
    const byButton = {
      placed: placed(),
      address: { ...router.state.location.search },
      focus: document.activeElement?.textContent,
    };
    await press("Board minutes");
    const pressed = {
      placed: placed(),
      text: panel().includes("Board minutes"),
    };
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await Promise.resolve();
    });
    await settle();

    expect({
      linked,
      byButton,
      pressed,
      byEscape: {
        placed: placed(),
        address: { ...router.state.location.search },
        focus: document.activeElement?.closest("[data-card-open]") !== null,
      },
    }).toStrictEqual({
      linked: { placed: "sheet", text: true },
      byButton: { placed: "none", address: {}, focus: "Handbook" },
      pressed: { placed: "sheet", text: true },
      byEscape: { placed: "none", address: {}, focus: true },
    });
  });

  it("keeps a source open in the card in the shelf's place as a chat docks beside the page, over nothing, closed by its close or Escape, and beside the page again as the chat goes", async () => {
    await shown([]);
    await press("Handbook");
    const wide = placed();
    // The chat docked beside the page: too narrow for the panel beside it, the window not.
    await resizedTo(...DOCKED);
    const docked = {
      placed: placed(),
      text: panel().includes("Invoices are paid on Fridays."),
      // Not modal: no sheet; the shelf out of reach in its place.
      sheet: document.querySelector('[role="dialog"]') !== null,
      shelf: shelfAway(),
    };
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>(
          '[data-slot=app-shell-page-in-card] button[aria-label="Close"]'
        )
        ?.click();
      await Promise.resolve();
    });
    await settle();
    const closed = {
      placed: placed(),
      shelf: shelfAway(),
      focus: document.activeElement?.textContent,
    };
    await press("Board minutes");
    const pressed = {
      placed: placed(),
      text: panel().includes("Board minutes"),
    };
    await act(async () => {
      document
        .querySelector(
          "[data-slot=app-shell-page-in-card] [data-slot=side-panel]"
        )
        ?.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          })
        );
      await Promise.resolve();
    });
    await settle();
    const escaped = {
      placed: placed(),
      focus: document.activeElement?.textContent,
    };
    await press("Board minutes");
    await resizedTo(1440);

    expect({
      wide,
      docked,
      closed,
      pressed,
      escaped,
      undocked: { placed: placed(), text: panel().includes("Board minutes") },
    }).toStrictEqual({
      wide: "beside",
      docked: { placed: "card", text: true, sheet: false, shelf: true },
      closed: { placed: "none", shelf: false, focus: "Handbook" },
      pressed: { placed: "card", text: true },
      escaped: { placed: "none", focus: "Board minutes" },
      undocked: { placed: "beside", text: true },
    });
  });

  it("closes a source open in the card on Back, the shelf back with focus on its card, and opens it there again on Forward", async () => {
    const { router } = await shown([]);
    await resizedTo(...DOCKED);
    // The card pressed takes focus, as a browser's click gives it.
    await act(async () => {
      [...document.querySelectorAll<HTMLElement>("[data-card-open]")]
        .find((each) => each.textContent.startsWith("Handbook"))
        ?.focus();
      await Promise.resolve();
    });
    await press("Handbook");
    const opened = placed();
    await act(async () => {
      router.history.back();
      await router.load();
    });
    await settle();
    const back = {
      placed: placed(),
      shelf: shelfAway(),
      focus: document.activeElement?.textContent,
    };
    await act(async () => {
      router.history.forward();
      await router.load();
    });
    await settle();
    expect({
      opened,
      back,
      forward: {
        placed: placed(),
        text: panel().includes("Invoices are paid on Fridays."),
        focus: document.activeElement?.getAttribute("aria-label"),
      },
    }).toStrictEqual({
      opened: "card",
      back: { placed: "none", shelf: false, focus: "Handbook" },
      forward: { placed: "card", text: true, focus: "Close" },
    });
  });

  it("gives the close focus as a source opens in the card while its text loads", async () => {
    const read = Promise.withResolvers<boolean>();
    await shown([], { firstRead: read.promise });
    await resizedTo(...DOCKED);
    await press("Handbook");
    const loading = {
      placed: placed(),
      focus: document.activeElement?.getAttribute("aria-label"),
    };
    read.resolve(true);
    await settle();
    expect(loading).toStrictEqual({ placed: "card", focus: "Close" });
  });

  it("keeps a file picked in the opened source, and focus in it, as a chat docks, the window shrinks to a phone's and widens again", async () => {
    await shown([]);
    await press("Handbook");
    const { picker } = versionFormOf();
    await pick(
      picker,
      new File(["WEBVTT"], "handbook.vtt", { type: "text/vtt" })
    );
    const upload = sidePanelButton("Upload new version");
    await act(async () => {
      upload?.focus();
      await Promise.resolve();
    });
    await resizedTo(...DOCKED);
    const docked = {
      placed: placed(),
      focused:
        document.activeElement?.closest("[data-slot=side-panel]") !== null,
    };
    await resizedTo(390);
    const phone = placed();
    await resizedTo(1440);

    expect({
      docked,
      phone,
      widened: placed(),
      same: sidePanelButton("Upload new version") === upload,
      chosen: upload?.getAttribute("aria-disabled"),
      // The sheet, opening, takes focus to its start; it stays in the panel.
      focused:
        document.activeElement?.closest("[data-slot=side-panel]") !== null,
    }).toStrictEqual({
      docked: { placed: "card", focused: true },
      phone: "sheet",
      widened: "beside",
      same: true,
      chosen: null,
      focused: true,
    });
  });

  it("keeps a delete under way as a chat docks beside the page, its button working and not to be pressed again", async () => {
    const deleted = Promise.withResolvers<boolean>();
    const { calls } = await shown([], { deleting: deleted.promise });
    await press("Handbook");
    await press("Delete");
    await press("Delete for good");
    await resizedTo(...DOCKED);
    const button = sidePanelButton("Delete");
    const busy = button?.getAttribute("aria-busy");
    await act(async () => {
      button?.click();
      await Promise.resolve();
    });
    await settle();
    const askedAgain = document.querySelector('[role="alertdialog"]') !== null;
    deleted.resolve(true);
    await settle();

    expect({
      busy,
      askedAgain,
      calls: calls.filter((call) => call.startsWith("delete")),
    }).toStrictEqual({
      busy: "true",
      askedAgain: false,
      calls: ["deleteUpload u-1"],
    });
  });

  it("keeps a new version uploading as a chat docks and goes and the window shrinks to a phone's, sent once", async () => {
    const versioned = Promise.withResolvers<boolean>();
    const { calls } = await shown([], { versioning: versioned.promise });
    await press("Handbook");
    const { picker, form } = versionFormOf();
    await pick(
      picker,
      new File(["WEBVTT"], "handbook.vtt", { type: "text/vtt" })
    );
    await act(async () => {
      form.querySelector<HTMLElement>('[role="checkbox"]')?.click();
      await Promise.resolve();
    });
    await submitted(form);
    await resizedTo(...DOCKED);
    const docked = { placed: placed(), busy: uploading() };
    await resizedTo(390);
    const phone = { placed: placed(), busy: uploading() };
    await resizedTo(1440);
    const undocked = { placed: placed(), busy: uploading() };
    versioned.resolve(true);
    await settle();

    expect({
      docked,
      phone,
      undocked,
      calls: calls.filter((call) => call.startsWith("uploadVersion")),
    }).toStrictEqual({
      docked: { placed: "card", busy: "true" },
      phone: { placed: "sheet", busy: "true" },
      undocked: { placed: "beside", busy: "true" },
      calls: ["uploadVersion u-1 handbook.vtt with memories"],
    });
  });

  it("keeps a new version's Upload in reach until a file is chosen, saying why on focus", async () => {
    await shown([]);
    await press("Handbook");
    const upload = [
      ...document.querySelectorAll<HTMLButtonElement>(
        "[data-slot=side-panel] button"
      ),
    ].find((each) => each.textContent.trim() === "Upload new version");
    const why = await whyOf(upload);

    expect({
      off: [upload?.getAttribute("aria-disabled"), upload?.disabled],
      focused: document.activeElement === upload,
      why,
    }).toStrictEqual({
      off: ["true", false],
      focused: true,
      why: {
        tooltip: "Choose a file first.",
        described: "Choose a file first.",
      },
    });
  });

  it("holds Upload new version while the upload is deleted, and Delete while a new version uploads, each saying why", async () => {
    const versioned = Promise.withResolvers<boolean>();
    const deleted = Promise.withResolvers<boolean>();
    await shown([], {
      versioning: versioned.promise,
      deleting: deleted.promise,
    });
    await press("Handbook");
    const { picker, form } = versionFormOf();
    await pick(
      picker,
      new File(["WEBVTT"], "handbook.vtt", { type: "text/vtt" })
    );
    await submitted(form);
    const deleteButton = [
      ...document.querySelectorAll<HTMLButtonElement>(
        "[data-slot=side-panel] button"
      ),
    ].find((each) => each.textContent.trim() === "Delete");
    const whileUploading = await whyOf(deleteButton);
    versioned.resolve(true);
    await settle();
    await press("Delete");
    await press("Delete for good");
    const upload = [
      ...document.querySelectorAll<HTMLButtonElement>(
        "[data-slot=side-panel] button"
      ),
    ].find((each) => each.textContent.trim() === "Upload new version");
    const whileDeleting = await whyOf(upload);
    deleted.resolve(true);
    await settle();

    expect({ whileUploading, whileDeleting }).toStrictEqual({
      whileUploading: {
        tooltip: "A new version is uploading.",
        described: "A new version is uploading.",
      },
      whileDeleting: {
        tooltip: "This upload is being deleted.",
        described: "This upload is being deleted.",
      },
    });
  });

  it.each([
    ["beside the shelf", undefined],
    ["in the card in the shelf's place", DOCKED],
  ] as const)(
    "gives focus to the card that took the place of the upload deleted %s",
    async (_where, docked) => {
      await shown([]);
      if (docked !== undefined) {
        await resizedTo(...docked);
      }
      await press("Handbook");
      const at = [...document.querySelectorAll("[data-card-open]")].findIndex(
        (each) => each.textContent.includes("Handbook")
      );
      await press("Delete");
      await press("Delete for good");
      await settle();
      const cards = [...document.querySelectorAll("[data-card-open]")];

      expect({
        closed: panel(),
        focus: document.activeElement === cards[Math.min(at, cards.length - 1)],
        handbook: cards.some((each) => each.textContent.includes("Handbook")),
        placed: placed(),
      }).toStrictEqual({
        closed: "",
        focus: true,
        handbook: false,
        placed: "none",
      });
    }
  );

  it("gives focus on a phone to the card that took the place of the upload deleted, though the shelf lists again after the sheet closed", async () => {
    const relisted = Promise.withResolvers<boolean>();
    await shown([], { window: 390, relisting: relisted.promise });
    await press("Handbook");
    await press("Delete");
    await press("Delete for good");
    const whileListing = placed();
    relisted.resolve(true);
    await settle();
    // The sheet asks again where focus goes, a turn later.
    await act(async () => {
      await settleTurn();
    });

    expect({
      whileListing,
      focus: document.activeElement?.closest("[data-card-open]")?.textContent,
    }).toStrictEqual({
      whileListing: "none",
      focus: "Board minutes",
    });
  });

  it("gives focus to the page's heading as a source a link opened turns out gone, with no card in its place", async () => {
    await shown([], { at: "/brain/sources?producer=upload&id=u-9" });

    expect({
      closed: panel(),
      focus: document.activeElement?.textContent,
    }).toStrictEqual({ closed: "", focus: "Sources" });
  });

  it("gives focus back to a search's result as the source it opened closes", async () => {
    await shown([]);
    await search("invoices");
    // Focused as it is pressed, as a browser does.
    await act(async () => {
      resultButton("Handbook")?.focus();
      await Promise.resolve();
    });
    await openResult("Handbook");
    const close = document.querySelector<HTMLButtonElement>(
      '[data-slot=side-panel] button[aria-label="Close"]'
    );
    await act(async () => {
      close?.click();
      await Promise.resolve();
    });
    await settle();
    const result = resultButton("Handbook");

    expect({
      closed: panel(),
      focus: result !== undefined && document.activeElement === result,
    }).toStrictEqual({ closed: "", focus: true });
  });

  it("shows recall's pack as core gives it, and opens a result's source at its version", async () => {
    const { calls } = await shown([]);
    await search("  invoices refunds  ");
    const resultText = section("Results");
    const pageText = document.body.textContent;
    await openResult("Handbook");

    expect({
      order:
        resultText.indexOf("Invoices are paid monthly.") <
        resultText.indexOf("Board minutes"),
      found: ["Exact match", "By meaning", "The best part of its passage"].map(
        (text) => resultText.includes(text)
      ),
      notFound: pageText.includes(
        "Nothing you may read holds refunds and INV-7."
      ),
      truncated: pageText.includes("More was found than fits"),
      opened: panel().includes("Invoices are paid monthly."),
      calls,
    }).toStrictEqual({
      order: true,
      found: [true, true, true],
      notFound: true,
      truncated: true,
      opened: true,
      calls: ["list", "search invoices refunds", "versions u-1", "read u-1@1"],
    });
  });

  it("shows every memory of the pack with where it came from, the passage around it on asking, and opens its source at its version", async () => {
    const { calls } = await shown([]);
    await search(remembered);
    const resultText = section("Results");
    const before = visibleText();
    await press("The passage around it");
    const opened = visibleText();
    await press("Open version 2");

    expect({
      memories: [
        "What the Brain remembers",
        "I pay invoices on Fridays",
        "pay them on Fridays",
        "Your own word",
        "Only you",
        "Confirmed",
        "By its words",
        "Invoices are paid on Fridays",
        "Upload",
        "Sources disagree",
        "Through what you asked about",
        "Invoices over 10,000 need a second approval",
        "A system's word",
        "An outside party's word",
      ].map((text) => resultText.includes(text)),
      nothingMatched: resultText.includes("Nothing you may read matched."),
      notFound: resultText.includes(
        "Nothing you may read holds refunds and INV-7."
      ),
      passage: {
        before: before.includes("Remember: I pay them on Fridays, always."),
        opened: opened.includes("Remember: I pay them on Fridays, always."),
      },
      source: panel().includes("Invoices are paid on Fridays."),
      calls,
    }).toStrictEqual({
      memories: Array.from({ length: 14 }, () => true),
      nothingMatched: false,
      notFound: true,
      passage: { before: false, opened: true },
      source: true,
      calls: ["list", `search ${remembered}`, "versions u-1", "read u-1@2"],
    });
  });

  it("opens a result at the version it cites, even after another version was picked in its panel", async () => {
    await shown([]);
    await search("invoices");
    await openResult("Handbook");
    const cited = panel();
    await press("Version 2");
    const picked = panel();
    await openResult("Handbook");

    expect({
      cited: cited.includes("Invoices are paid monthly."),
      picked: picked.includes("Invoices are paid on Fridays."),
      again: panel().includes("Invoices are paid monthly."),
    }).toStrictEqual({ cited: true, picked: true, again: true });
  });

  it("shows a version picked as loading until its own text arrives, never the text of the one before", async () => {
    const read = Promise.withResolvers<boolean>();
    await shown([], { firstRead: read.promise });
    await press("Handbook");
    const newest = panel();
    await press("Version 1");
    const waiting = panel();
    read.resolve(true);
    await settle();

    expect({
      newest: newest.includes("Invoices are paid on Fridays."),
      waiting: waiting.includes("Invoices are paid on Fridays."),
      arrived: panel().includes("Invoices are paid monthly."),
    }).toStrictEqual({ newest: true, waiting: false, arrived: true });
  });

  it("says once that a search found nothing, and what wasn't found only beside what was", async () => {
    await shown([]);
    await search(unmatched);
    const nothing = document.body.textContent;
    await search("invoices refunds");
    const some = document.body.textContent;

    expect({
      nothing: [
        "Nothing you may read matched.",
        `Nothing you may read holds ${unmatched}.`,
      ].map((text) => nothing.includes(text)),
      some: some.includes("Nothing you may read holds refunds and INV-7."),
    }).toStrictEqual({ nothing: [true, false], some: true });
  });

  it("says when there is nothing in the Brain the person may read", async () => {
    await shown([], { empty: true });

    expect(document.body.textContent).toContain(
      "Nothing in the Brain you may read yet"
    );
  });

  it("asks one search at a time: a question sent while one is searched is not asked", async () => {
    const answered = Promise.withResolvers<boolean>();
    const { calls } = await shown([], {
      searched: async () => await answered.promise,
    });
    await search("invoices");
    await search("refunds");
    answered.resolve(true);
    await settle();

    expect({
      calls,
      shown: section("Results").includes("Invoices are paid monthly."),
    }).toStrictEqual({ calls: ["list", "search invoices"], shown: true });
  });

  it("drops the answer of a search that was cleared, and shows the one asked since", async () => {
    const late = Promise.withResolvers<boolean>();
    const since = Promise.withResolvers<boolean>();
    await shown([], {
      searched: async (question) =>
        await (question === unmatched ? since : late).promise,
    });
    await search("invoices");
    await press("Back to sources");
    await search(unmatched);
    late.resolve(true);
    await settle();
    const before = document.body.textContent;
    since.resolve(true);
    await settle();

    expect({
      late: before.includes("Invoices are paid monthly."),
      searching: before.includes("Searching"),
      answered: document.body.textContent.includes(
        "Nothing you may read matched."
      ),
    }).toStrictEqual({ late: false, searching: true, answered: true });
  });

  it("says what the Brain keeps of a person's own connections, marks each it keeps reads from and each that can't tell what changed in it, and leaves the section out when there are none", async () => {
    await shown([
      {
        name: "Gmail",
        status: "connected",
        matches: [],
        keepsReads: true,
      },
      {
        name: "Microsoft 365",
        status: "connected",
        matches: [],
      },
      {
        name: "HubSpot",
        status: "connected",
        matches: [],
        activityGap: true,
      },
    ]);
    const feeds = section("How your connections feed the Brain");
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown([]);
    const none = section("How your connections feed the Brain");

    expect({ feeds, none }).toStrictEqual({
      feeds:
        "How your connections feed the Brain" +
        "When an agent reads for you through an account you connected yourself, the Brain keeps what it read for you alone, while that account stays connected: one Gmail message or attachment, one OneNote page, or the answer of a read in another app, the company’s records included. Everything else agents search live when you ask, and the Brain keeps nothing of it." +
        "GmailThe Brain may keep, for you alone, some of what an agent reads for you through this connection, while it stays connected." +
        "Microsoft 365Searched live, nothing kept." +
        "HubSpotSearched live, nothing kept." +
        "A gap: this connection can’t tell Grasp what changed in it, so Grasp sees only what is done there through Grasp.",
      none: "",
    });
  });

  it("shows each shared connection the person may read once, with its count and last read, and a record from one with when it was read", async () => {
    await shown([], { kept: true });
    const kept = section("What agents read through shared connections");
    await search("rotterdam");
    // A passage from a source the list hasn't shown is named by what added it.
    await openResult("Read from a shared connection");
    const opened = panel();
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown([]);

    expect({
      kept: ["HubSpot (sales@acme.test)", "3 records kept", "Last read"].map(
        (text) => kept.includes(text)
      ),
      opened: ["Deal Rotterdam warehouse", "Read from HubSpot on"].map((text) =>
        opened.includes(text)
      ),
      // None the person may read: no section at all.
      none: section("What agents read through shared connections"),
    }).toStrictEqual({
      kept: [true, true, true],
      opened: [true, true],
      none: "",
    });
  });

  it("lists the Brain's own sources among the kept ones, newest first, the older ones once core's pages reach them, and opens one on its own page", async () => {
    const { router } = await shown([], {
      sources: [
        {
          id: "src-finance",
          kind: "interview",
          title: "Finance lead interview",
          date: "2026-11-12",
          who: "Finance lead",
          how: "Live, 45 minutes",
        },
        {
          id: "src-directory",
          kind: "import",
          title: "Directory",
          date: "2026-11-01",
        },
        {
          id: "src-standup",
          kind: "document",
          title: "Standup",
          date: "2026-11-02",
          who: "Ops",
          transcriptTurns: 12,
        },
        {
          id: "src-gone",
          kind: "chat",
          title: "Forgotten chat",
          date: "2026-11-11",
          removedAt: "2026-11-13",
        },
      ],
    });
    const firstPage = section("Sources you may read");
    await press("Show more");
    const listedText = section("Sources you may read");
    const order = [
      "Finance lead interview",
      "Handbook",
      "Board minutes",
      "No first line",
      "Directory",
    ].map((title) => listedText.indexOf(title));
    await follow("Finance lead interview");

    expect({
      waited: firstPage.includes("Directory"),
      found: order.every((at) => at >= 0),
      order: order.toSorted((a, b) => a - b),
      gone: listedText.includes("Forgotten chat"),
      // What each is, then who added it and how; a transcript said as one,
      // and a kept source by what produced it.
      origin: [
        "Interview · Finance lead · Live, 45 minutes",
        "Transcript · Ops",
        "Import",
        "Workflow run",
      ].map((words) => listedText.includes(words)),
      at: router.state.location.pathname,
    }).toStrictEqual({
      waited: false,
      found: true,
      order,
      gone: false,
      origin: [true, true, true, true],
      at: "/brain/src-finance",
    });
  });

  it("opens a saved result at its pinned version and updates the shelf when unsaved", async () => {
    const { router, calls } = await shown([], {
      at: "/brain/sources?scope=saved",
    });
    await press("Invoice ready");
    expect(router.state.location.search).toMatchObject({
      scope: "saved",
      producer: "run",
      id: "run-1",
      version: 1,
    });
    expect(panel()).toContain("Invoice ready");
    await press("Unsave");
    expect(calls).toContain("bookmark run-1 false");
    expect(document.body.textContent).toContain("No saved results");
    expect(panel()).toContain("Invoice ready");
  });

  it("holds on Only you what only the person may read, keeps the shelf in the address, and opens the source and version a link names", async () => {
    const { router } = await shown([], {
      sources: [
        {
          id: "src-finance",
          kind: "interview",
          title: "Finance lead interview",
          date: "2026-11-12",
        },
      ],
    });
    const pill = [
      ...document.querySelectorAll<HTMLElement>('[role="tab"]'),
    ].find((each) => each.textContent.trim() === "Only you");
    await act(async () => {
      pill?.click();
      await Promise.resolve();
    });
    await settle();
    const own = section("Sources you may read");
    const ownSearch = { ...router.state.location.search };
    await act(async () => {
      await router.navigate({
        to: "/brain/sources",
        search: { producer: "upload", id: "u-1", version: 1 },
      });
    });
    await settle();
    const linked = panel();
    // As typed in the address bar, read through the route's own reading.
    await act(async () => {
      router.history.push("/brain/sources?producer=nobody&id=u-1");
      await router.load();
    });
    await settle();

    expect({
      own: ["Handbook", "Board minutes", "Finance lead interview"].map(
        (title) => own.includes(title)
      ),
      ownSearch,
      linked: ["Handbook draft", "Invoices are paid monthly."].map((text) =>
        linked.includes(text)
      ),
      // A link that names something malformed opens the shelf, nothing guessed.
      malformed: panel(),
    }).toStrictEqual({
      own: [true, false, false],
      ownSearch: { scope: "own" },
      linked: [true, true],
      malformed: "",
    });
  });

  it("offers Show more on Only you while the first page holds only what others may read too", async () => {
    const { calls } = await shown([], {
      othersOnly: true,
      at: "/brain/sources?scope=own",
    });
    await press("Show more");

    expect(calls).toStrictEqual(["list", `list after ${minutes.id}`]);
  });

  it("keeps the version chosen in the address, so a copy of it opens that version and back shows the one before", async () => {
    const { router } = await shown([]);
    await act(async () => {
      await router.navigate({
        to: "/brain/sources",
        search: { producer: "upload", id: "u-1", version: 2 },
      });
    });
    await settle();
    await press("Version 1");
    const chosen = { ...router.state.location.search };
    const copied = router.state.location.href;
    const shownChosen = panel();
    await act(async () => {
      router.history.back();
      await router.load();
    });
    await settle();
    const back = { search: { ...router.state.location.search }, text: panel() };
    await act(async () => {
      router.history.push(copied);
      await router.load();
    });
    await settle();

    expect({
      chosen,
      shownChosen: shownChosen.includes("Invoices are paid monthly."),
      back: {
        search: back.search,
        text: back.text.includes("Invoices are paid on Fridays."),
      },
      copied: panel().includes("Invoices are paid monthly."),
    }).toStrictEqual({
      chosen: { producer: "upload", id: "u-1", version: 1 },
      shownChosen: true,
      back: {
        search: { producer: "upload", id: "u-1", version: 2 },
        text: true,
      },
      copied: true,
    });
  });

  it("opens the shelf for a link with a malformed version or id, or to a source with no version the person may read, and opens one past the shelf's first page", async () => {
    const { router, calls } = await shown([]);
    const at = async (address: string): Promise<string> => {
      await act(async () => {
        router.history.push(address);
        await router.load();
      });
      await settle();
      return panel();
    };
    const malformed = [
      await at("/brain/sources?producer=upload&id=u-1&version=0"),
      await at("/brain/sources?producer=upload&id=u-1&version=two"),
      await at("/brain/sources?producer=upload&id=%20%20"),
    ];
    const asked = calls.filter((call) => call.startsWith("versions"));
    const foreignPanel = await at(
      `/brain/sources?producer=upload&id=${foreign.id}`
    );
    const afterForeign = {
      search: { ...router.state.location.search },
      text: document.body.textContent.includes("You can't read this source"),
    };
    const past = await at(`/brain/sources?producer=upload&id=${pricing.id}`);

    expect({
      malformed,
      asked,
      foreignPanel,
      afterForeign,
      past: past.includes("Pricing sheet"),
    }).toStrictEqual({
      malformed: ["", "", ""],
      asked: [],
      foreignPanel: "",
      // The shelf, in place of the link to it.
      afterForeign: { search: {}, text: false },
      past: true,
    });
  });

  it("says why core refused reading a linked source's versions, and keeps it open", async () => {
    const { router } = await shown([], {
      versionsRefusal: "Core is busy. Try again in a moment.",
    });
    await act(async () => {
      await router.navigate({
        to: "/brain/sources",
        search: { producer: "upload", id: "u-1" },
      });
    });
    await settle();

    expect({
      said: panel().includes("Core is busy. Try again in a moment."),
      search: { ...router.state.location.search },
    }).toStrictEqual({
      said: true,
      search: { producer: "upload", id: "u-1" },
    });
  });

  it("lists the files chosen or dropped with their formats' marks, takes one away, and uploads the rest for everyone", async () => {
    const { calls, uploadIds } = await shown([]);
    await openUpload();
    await pick(
      uploadPicker(),
      new File(["%PDF"], "Plan.pdf", { type: "application/pdf" })
    );
    // A folder dropped beside them is no file to upload; dragged text isn't either.
    await dropped(
      [
        new File(["deck"], "Pitch.pptx"),
        new File(["a,b"], "Budget.xlsx"),
        new File(["?"], "photo.heic"),
      ],
      { folders: ["archive.txt"], strings: ["Plan"] }
    );
    const queued = queuedFiles();
    const label = [...(uploadDialog()?.querySelectorAll("button") ?? [])]
      .find((each) => each.textContent.startsWith("Upload"))
      ?.textContent.startsWith("Upload 3 files");
    await act(async () => {
      uploadDialog()
        ?.querySelector<HTMLElement>('[aria-label="Remove Budget.xlsx"]')
        ?.click();
      await Promise.resolve();
    });
    await settle();
    const left = queuedFiles().map(({ name }) => name);
    await chooseReaders("Everyone");
    const consent =
      uploadDialog()?.querySelector<HTMLElement>('[role="checkbox"]');
    expect(consent?.getAttribute("aria-checked")).toBe("false");
    await act(async () => {
      consent?.click();
      await Promise.resolve();
    });
    await uploadPressed();

    expect({
      listed: queued.map(({ format }) => format),
      unreadable: queued[3]?.text.includes(
        "Grasp can't read this kind of file"
      ),
      label,
      left,
      closed: uploadDialog() === null,
      ids: new Set(uploadIds).size,
      calls: calls.filter((call) => call.startsWith("upload")),
    }).toStrictEqual({
      listed: ["pdf", "powerpoint", "excel", "document"],
      unreadable: true,
      label: true,
      left: ["Plan.pdf", "Pitch.pptx", "photo.heic"],
      // The file Grasp can't read, named so on its row, is left out.
      closed: true,
      ids: 2,
      calls: [
        "upload Plan.pdf (4 bytes) for everyone with memories",
        "upload Pitch.pptx (4 bytes) for everyone with memories",
      ],
    });
  });

  it("opens Import files with the files dropped anywhere on the page, and veils the page while they are over it", async () => {
    await shown([]);
    const head = document.querySelector("h1");
    if (head === null) {
      throw new TypeError("No page head");
    }
    // A folder among the files dropped is left out, the files kept.
    const dataTransfer = transferOf(
      [new File(["%PDF"], "Plan.pdf", { type: "application/pdf" })],
      { folders: ["archive.txt"] }
    );
    const drag = async (type: string) => {
      await act(async () => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
        head.dispatchEvent(event);
        await Promise.resolve();
      });
      await settle();
    };
    await drag("dragenter");
    await drag("dragover");
    const veiled = visibleText().includes("Drop files to import into Sources");
    await drag("drop");

    expect({
      veiled,
      after: visibleText().includes("Drop files to import into Sources"),
      queued: queuedFiles().map(({ name }) => name),
    }).toStrictEqual({ veiled: true, after: false, queued: ["Plan.pdf"] });
  });

  it("says why core refused its list, beside the Brain's own sources it still shows, and never that there is nothing", async () => {
    await shown([], {
      refusal: "You aren't a member of this organization.",
      sources: [
        {
          id: "src-finance",
          kind: "interview",
          title: "Finance lead interview",
          date: "2026-11-12",
        },
      ],
    });
    const text = document.body.textContent;

    expect({
      refusal: text.includes("You aren't a member of this organization."),
      own: text.includes("Finance lead interview"),
      empty: text.includes("Nothing in the Brain you may read yet"),
    }).toStrictEqual({ refusal: true, own: true, empty: false });
  });

  it("uploads a file for the team chosen, then offers its uploader a new version and deleting it", async () => {
    // React says what it can't render right (two children of one key) here.
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { calls } = await shown([]);
    await openUpload();
    await pick(
      uploadPicker(),
      new File(["WEBVTT"], "notes.vtt", { type: "text/vtt" })
    );
    const options = readerCards().map(({ title }) => title);
    const teamBefore = uploadDialog()?.querySelector('[aria-label="Team"]');
    await chooseReaders("A team");
    // A team of theirs is chosen at once: the first, here their one.
    const team = uploadDialog()
      ?.querySelector('[aria-label="Team"]')
      ?.textContent.trim();
    await uploadPressed();
    await settle();
    const dialogClosed = uploadDialog() === null;
    await press("Handbook");
    await settle();
    const opened = panel();
    await press("Delete");
    await press("Delete for good");
    await settle();

    expect({
      options,
      teamBefore: teamBefore ?? null,
      team,
      errors: errors.mock.calls.map(([message]) => String(message)),
      dialogClosed,
      opened: [
        "Team Finance can read this upload.",
        "Upload new version",
        "Delete",
      ].map((text) => opened.includes(text)),
      closed: panel(),
      calls: calls.filter((call) => !call.startsWith("read")),
    }).toStrictEqual({
      options: ["Only me", "Everyone", "A team"],
      teamBefore: null,
      team: "Finance",
      errors: [],
      dialogClosed: true,
      opened: [true, true, true],
      closed: "",
      calls: [
        "list",
        "upload notes.vtt (6 bytes) for team t-1",
        "list",
        "versions u-2",
        "versions u-1",
        "deleteUpload u-1",
        "list",
      ],
    });
  });

  it("chooses Only me until the person picks other readers, and says why an upload or an upload's details were refused", async () => {
    const refused = "Files are being read for many people at the moment.";
    await shown([], { uploadRefusal: refused });
    await openUpload();
    const picker = uploadPicker();
    const chosen = readerCards()
      .filter(({ radio }) => radio.checked)
      .map(({ title }) => title);
    const emptyText = uploadText();
    await pick(picker, new File(["WEBVTT"], "notes.vtt", { type: "text/vtt" }));
    await uploadPressed();
    const refusedText = uploadText();
    await cancelUpload();
    await press("Handbook");
    await settle();

    expect({
      chosen,
      accepts: picker.accept,
      // The limit, as core's own holds it.
      says: emptyText.includes(
        "PDF, Word, Excel, PowerPoint or text, up to 10 MB"
      ),
      uploadSaysWhy: refusedText.includes(refused),
      panelSaysWhy: panel().includes(refused),
    }).toStrictEqual({
      chosen: ["Only me"],
      accepts: Object.keys(uploadTypes)
        .map((type) => `.${type}`)
        .join(","),
      says: true,
      uploadSaysWhy: true,
      panelSaysWhy: true,
    });
  });

  it("says it uploads while it does, says a file's text is too long in the person's words, and retries with the same upload's id", async () => {
    // A refused Upload shows so for a moment, and takes no press meanwhile.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = Promise.withResolvers<boolean>();
    const { uploadIds } = await shown([], {
      uploading: held.promise,
      firstUploadRefused: {
        code: "brain.upload_text_too_long",
        message: "Core's own words",
      },
    });
    await choose("long.vtt");
    await submit();
    const whileHeld =
      uploadDialog()?.querySelector('[aria-busy="true"]') !== null;
    held.resolve(true);
    await settle();
    const refusedText = uploadText();
    act(() => {
      vi.advanceTimersByTime(durations.hold);
    });
    await submit();
    await choose("other.vtt");
    await submit();

    expect({
      whileHeld,
      refused: [
        refusedText.includes("This file's text is too long to keep."),
        refusedText.includes("Core's own words"),
      ],
      sameOnRetry: uploadIds[0] === uploadIds[1],
      newForAnotherFile: uploadIds[2] !== uploadIds[1],
      ids: uploadIds.length,
    }).toStrictEqual({
      whileHeld: true,
      refused: [true, false],
      sameOnRetry: true,
      newForAnotherFile: true,
      ids: 3,
    });
  });

  it("starts a fresh upload when extraction is allowed after a failed attempt", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { uploadIds, calls } = await shown([], {
      firstUploadRefused: {
        code: "internal.unexpected",
        message: "Lost reply",
      },
    });
    await choose("policy.vtt");
    await submit();
    act(() => {
      vi.advanceTimersByTime(durations.hold);
    });
    await act(async () => {
      uploadDialog()?.querySelector<HTMLElement>('[role="checkbox"]')?.click();
      await Promise.resolve();
    });
    await submit();
    expect(new Set(uploadIds).size).toBe(2);
    expect(calls.filter((call) => call.startsWith("upload"))).toStrictEqual([
      "upload policy.vtt (6 bytes) for me with memories",
    ]);
  });

  it("starts a fresh upload when other readers are chosen after a failed attempt", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { uploadIds, calls } = await shown([], {
      firstUploadRefused: {
        code: "internal.unexpected",
        message: "Lost reply",
      },
    });
    await choose("policy.vtt");
    await submit();
    act(() => {
      vi.advanceTimersByTime(durations.hold);
    });
    await act(async () => {
      readerCards()
        .find(({ title }) => title === "Everyone")
        ?.radio.click();
      await Promise.resolve();
    });
    await submit();
    expect(new Set(uploadIds).size).toBe(2);
    expect(calls.filter((call) => call.startsWith("upload"))).toHaveLength(1);
  });

  it("keeps the file picker out of reach while a file uploads, so the next file chosen isn't lost", async () => {
    const held = Promise.withResolvers<boolean>();
    await shown([], { uploading: held.promise });
    await openUpload();
    await pick(
      uploadPicker(),
      new File(["WEBVTT"], "first.vtt", { type: "text/vtt" })
    );
    await chooseReaders("A team");
    const before = uploadPicker().disabled;
    await uploadPressed();
    const whileUploading = uploadPicker().disabled;
    // What waits for the upload stays in reach, off, and says why.
    const dialog = uploadDialog();
    const waiting = [
      ...(dialog?.querySelectorAll<HTMLElement>(
        '[aria-label="Remove first.vtt"], input[type="radio"]'
      ) ?? []),
      ...[...(dialog?.querySelectorAll("button") ?? [])].filter((each) =>
        each.textContent.includes("Drop more files")
      ),
    ];
    const waitingOff = waiting.every(
      (each) =>
        each.getAttribute("aria-disabled") === "true" &&
        !each.hasAttribute("disabled")
    );
    // The team chosen stays shown, in reach, and doesn't open.
    const team = dialog?.querySelector<HTMLElement>('[aria-label="Team"]');
    const teamShown = {
      words: team?.textContent.trim(),
      off: team?.hasAttribute("disabled"),
      why: team?.dataset.tooltipTrigger !== undefined,
      readOnly: team?.getAttribute("aria-readonly"),
    };
    // Each in a tooltip saying why (a browser shows it on hover and focus).
    const said = waiting.every(
      (each) => each.closest("[data-tooltip-trigger]") !== null
    );
    // Each says why as keyboard focus reaches it: the radio, Cancel and
    // the team chosen, in a tooltip and as their description.
    const everyone = readerCards().find(
      (each) => each.title === "Everyone"
    )?.radio;
    const cancel = [...(dialog?.querySelectorAll("button") ?? [])].find(
      (each) => each.textContent.trim() === "Cancel"
    );
    const why = {
      // Its own words first, then why.
      radio: await whyOf(everyone),
      cancel: await whyOf(cancel),
      team: await whyOf(team),
    };
    // Pressed, or opened by its keys, the team chosen opens no list.
    await act(async () => {
      team?.click();
      team?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
      await Promise.resolve();
    });
    await settle();
    const listbox = team?.getAttribute("aria-expanded");
    // Cancel can't take the form, and the file it holds, away meanwhile.
    await cancelUpload();
    const stillOpen =
      uploadDialog()?.querySelector('[aria-busy="true"]') !== null &&
      uploadDialog() !== null;
    held.resolve(true);
    await settle();
    await openUpload();

    expect({
      before,
      whileUploading,
      waiting: {
        // Remove, the three choices of readers, and the strip to add more.
        count: waiting.length,
        off: waitingOff,
        said,
      },
      teamShown,
      why,
      radioType: everyone?.type,
      listbox,
      stillOpen,
      after: uploadPicker().disabled,
    }).toStrictEqual({
      before: false,
      whileUploading: true,
      waiting: { count: 5, off: true, said: true },
      teamShown: { words: "Finance", off: false, why: true, readOnly: "true" },
      why: {
        radio: {
          tooltip: "Files are still uploading.",
          described: "Anyone in your company Files are still uploading.",
        },
        cancel: {
          tooltip: "Files are still uploading.",
          described: "Files are still uploading.",
        },
        team: {
          tooltip: "Files are still uploading.",
          described: "Files are still uploading.",
        },
      },
      radioType: "radio",
      listbox: "false",
      stillOpen: true,
      after: false,
    });
  });

  it("keeps Upload in reach while there is no file Grasp can read, saying why", async () => {
    await shown([]);
    await openUpload();
    await pick(
      uploadPicker(),
      new File(["MZ"], "setup.exe", { type: "application/x-msdownload" })
    );
    const upload = [...(uploadDialog()?.querySelectorAll("button") ?? [])].find(
      (each) => each.textContent.trim().startsWith("Upload")
    );

    expect({
      off: [upload?.getAttribute("aria-disabled"), upload?.disabled],
      why: await whyOf(upload),
    }).toStrictEqual({
      off: ["true", false],
      why: {
        tooltip: "Add a file Grasp can read.",
        described: "Add a file Grasp can read.",
      },
    });
  });

  it("leaves the source opened meanwhile open when a new version or a delete of another one finishes", async () => {
    const versioned = Promise.withResolvers<boolean>();
    const deleted = Promise.withResolvers<boolean>();
    await shown([], {
      versioning: versioned.promise,
      deleting: deleted.promise,
    });
    // A new version of the handbook, still under way as the minutes open.
    await press("Handbook");
    await settle();
    const versionPicker = [...document.querySelectorAll("input")].find(
      (input) =>
        input.type === "file" &&
        input.closest("[data-slot=side-panel]") !== null
    );
    const versionForm = versionPicker?.closest("form");
    if (!(versionPicker && versionForm)) {
      throw new TypeError("No new version form");
    }
    await act(async () => {
      Object.defineProperty(versionPicker, "files", {
        configurable: true,
        value: [new File(["WEBVTT"], "handbook.vtt", { type: "text/vtt" })],
      });
      versionPicker.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });
    await act(async () => {
      versionForm.requestSubmit();
      await Promise.resolve();
    });
    await press("Board minutes");
    await settle();
    versioned.resolve(true);
    await settle();
    const afterVersion = panel();
    // A delete of the handbook, still under way as the minutes open.
    await press("Handbook");
    await settle();
    await press("Delete");
    await press("Delete for good");
    await press("Board minutes");
    await settle();
    deleted.resolve(true);
    await settle();
    const afterDelete = panel();

    expect({
      afterVersion: [
        afterVersion.includes("Board minutes"),
        afterVersion.includes("Invoices"),
      ],
      afterDelete: [
        afterDelete.includes("Board minutes"),
        afterDelete.includes("Invoices"),
      ],
    }).toStrictEqual({
      afterVersion: [true, false],
      afterDelete: [true, false],
    });
  });

  it("offers a shared upload's uploader a Delete that removes it for everyone, them included, saying so", async () => {
    const { calls } = await shown([], { handbookDeletes: "remove" });
    await press("Handbook");
    await settle();
    await press("Delete");
    const told = document.body.textContent.includes(
      "Nobody can find or read it from then on, you included, and it can't be brought back. The Brain keeps its history until an admin erases it."
    );
    await answer("Delete");

    expect({
      told,
      calls: calls.filter((call) => call.startsWith("delete")),
      closed: panel(),
    }).toStrictEqual({
      told: true,
      calls: ["deleteUpload u-1"],
      closed: "",
    });
  });

  it("offers a reader who may not delete a shared upload no Delete, and no admin's listing", async () => {
    await shown([], { handbookDeletes: null });
    await press("Handbook");
    await settle();

    expect({
      deleteOffered: [...document.querySelectorAll("button")].some(
        (button) => button.textContent.trim() === "Delete"
      ),
      sharedListed: document.body.textContent.includes("Shared uploads"),
    }).toStrictEqual({ deleteOffered: false, sharedListed: false });
  });

  it("lists shared uploads for an admin from the page's menu, by name only if they may read it, team and uploader, and erases one for good", async () => {
    const { calls } = await shown([], { admin: true });
    const before = calls.filter((call) => call.startsWith("sharedUploads"));
    await openSharedUploads();
    const sharedText = sharedUploads();
    // Each row's button, by what a screen reader says of it.
    const labels = [...document.querySelectorAll("button")].flatMap(
      (button) => {
        const label = button.getAttribute("aria-label");
        return label !== null && label.startsWith("Erase ") ? [label] : [];
      }
    );
    await press("Erase for good");
    const told =
      document.querySelector('[role="alertdialog"]')?.textContent ?? "";
    await answer("Erase for good");
    await settle();

    expect({
      listed: [
        "Payroll.vtt",
        "Team Payroll",
        "Uploaded by Ada",
        "An upload",
        "A deleted team",
        "Uploaded by Grace",
        "Removed by its uploader",
      ].map((text) => sharedText.includes(text)),
      // The one in use isn't marked removed.
      removedMarks: sharedText.split("Removed by its uploader").length - 1,
      labels,
      // What it erases, and that a workflow's kept state stays unread.
      told: [
        "Every version of it is erased from the Brain",
        "What a workflow kept from it between its runs isn't erased, but it is no longer shown or used.",
      ].map((text) => told.includes(text)),
      after: ["Payroll.vtt", "An upload"].map((text) =>
        sharedUploads().includes(text)
      ),
      calls: calls.filter(
        (call) => call.startsWith("sharedUploads") || call.startsWith("delete")
      ),
      // Read only once the dialog opens.
      before,
    }).toStrictEqual({
      listed: [true, true, true, true, true, true, true],
      removedMarks: 1,
      labels: ["Erase Payroll.vtt for good", "Erase this upload for good"],
      told: [true, true],
      after: [false, true],
      calls: ["sharedUploads", "deleteUpload u-3", "sharedUploads"],
      before: [],
    });
  });

  it("shows the shared upload being erased at work, and holds the others' Erase for good saying why", async () => {
    const erasing = Promise.withResolvers<boolean>();
    await shown([], { admin: true, deleting: erasing.promise });
    await openSharedUploads();
    await press("Erase for good");
    await answer("Erase for good");
    const erased = labelled("Erase Payroll.vtt for good");
    const other = labelled("Erase this upload for good");
    const state = {
      erased: erased?.getAttribute("aria-busy"),
      other: [other?.getAttribute("aria-disabled"), other?.disabled],
    };
    const why = await whyOf(other);
    erasing.resolve(true);
    await settle();

    expect({ state, why }).toStrictEqual({
      state: { erased: "true", other: ["true", false] },
      why: {
        tooltip: "Another upload is being erased.",
        described: "Another upload is being erased.",
      },
    });
  });

  it("refuses a file past the limit, new or as a new version, before reading or sending it", async () => {
    const { calls, uploadIds, versionIds } = await shown([]);
    const tooLarge = uploadMaxBytes + 1;
    await openUpload();
    await pick(uploadPicker(), fileSized("large.vtt", tooLarge));
    await uploadPressed();
    const refusedText = uploadText();
    await cancelUpload();
    await press("Handbook");
    await settle();
    const version = versionFormOf();
    await pick(version.picker, fileSized("large 2.vtt", tooLarge));
    await submitted(version.form);

    expect({
      sent: [uploadIds.length, versionIds.length],
      calls: calls.filter((call) => call.startsWith("upload")),
      // Named on its row as soon as it is chosen; a new version says so when sent.
      said: [
        refusedText.includes("large.vtt") &&
          refusedText.includes("Larger than 10 MB"),
        panel().includes("This file is larger than 10 MB."),
      ],
    }).toStrictEqual({ sent: [0, 0], calls: [], said: [true, true] });
  });

  it("retries a new version with the same version's id, and gives another file a new one", async () => {
    const lost = "The connection was lost.";
    const { versionIds } = await shown([], { firstVersionRefused: lost });
    await press("Handbook");
    await settle();
    const { picker, form } = versionFormOf();
    await pick(picker, new File(["WEBVTT"], "v2.vtt", { type: "text/vtt" }));
    await submitted(form);
    const refusedText = panel();
    await submitted(form);
    // The panel shows the new version, with a form of its own.
    const next = versionFormOf();
    await pick(
      next.picker,
      new File(["WEBVTT"], "v3.vtt", { type: "text/vtt" })
    );
    await submitted(next.form);

    expect({
      refused: refusedText.includes(lost),
      sameOnRetry: versionIds[0] === versionIds[1],
      newForAnotherFile: versionIds[2] !== versionIds[1],
      ids: versionIds.length,
    }).toStrictEqual({
      refused: true,
      sameOnRetry: true,
      newForAnotherFile: true,
      ids: 3,
    });
  });

  it("starts a fresh version change when extraction is unchecked after a lost reply", async () => {
    const { versionIds, calls } = await shown([], {
      firstVersionRefused: "Lost reply",
    });
    await press("Handbook");
    await settle();
    const { picker, form } = versionFormOf();
    await pick(picker, new File(["WEBVTT"], "v2.vtt", { type: "text/vtt" }));
    const toggle = async () => {
      await act(async () => {
        form.querySelector<HTMLElement>('[role="checkbox"]')?.click();
        await Promise.resolve();
      });
    };
    await toggle();
    await submitted(form);
    await toggle();
    await submitted(form);
    expect(new Set(versionIds).size).toBe(2);
    expect(
      calls.filter((call) => call.startsWith("uploadVersion"))
    ).toStrictEqual(["uploadVersion u-1 v2.vtt"]);
  });

  it("reads again what is there after a delete answered as not found, done before or no longer theirs, with no refusal shown", async () => {
    const { calls } = await shown([], { admin: true, deleteAnswerLost: true });
    await press("Handbook");
    await settle();
    await press("Delete");
    const before = calls.length;
    await press("Delete for good");
    await settle();
    const afterPanel = calls.slice(before);
    // The first row's: Payroll.vtt.
    await openSharedUploads();
    await press("Erase for good");
    const beforeErase = calls.length;
    await answer("Erase for good");
    await settle();

    expect({
      refusalShown: document.body.textContent.includes(
        "This upload no longer exists"
      ),
      // The list and the opened source, read again: still open.
      afterPanel: afterPanel.filter(
        (call) => call === "list" || call === "versions u-1"
      ),
      stillOpen: panel().includes("Handbook"),
      afterErase: calls
        .slice(beforeErase)
        .filter((call) => call !== "list" && !call.startsWith("read")),
    }).toStrictEqual({
      refusalShown: false,
      // The opened source's panel first, then the list round it.
      afterPanel: ["versions u-1", "list"],
      stillOpen: true,
      afterErase: ["deleteUpload u-3", "sharedUploads"],
    });
  });

  it("reads an admin's shared uploads afresh each time their dialog opens, so an upload since is among them", async () => {
    const { calls } = await shown([], { admin: true });
    await openSharedUploads();
    await act(async () => {
      document
        .querySelector<HTMLElement>('[role="dialog"] [aria-label="Close"]')
        ?.click();
      await Promise.resolve();
    });
    await settle();
    const closed = sharedUploads();
    await openUpload();
    await pick(
      uploadPicker(),
      new File(["WEBVTT"], "notes.vtt", { type: "text/vtt" })
    );
    await uploadPressed();
    await settle();
    await openSharedUploads();

    expect({
      closed,
      calls: calls.filter((call) => call.startsWith("sharedUploads")),
    }).toStrictEqual({
      closed: "",
      calls: ["sharedUploads", "sharedUploads"],
    });
  });

  it("shows what the Brain learned from the version shown: what it added, replaced, what is no longer in it, and what contradicts it", async () => {
    await shown([], { learned: { "u-1@2": handbookLearned } });
    await press("Handbook");
    const learned = learnedSection() ?? "";

    expect(
      [
        "This version added 1 memory.",
        "Invoices are paid on Fridays",
        "Paying invoices",
        "New",
        "This version replaced 1 memory from an earlier version.",
        "Invoices are paid monthly",
        "Invoice",
        "1 memory from an earlier version is no longer in this source.",
        "Invoices are checked by hand",
        "1 memory this version added is contradicted elsewhere.",
        "Contradicted by: Invoices are paid on Mondays",
        "More memories contradict it.",
      ].filter((text) => !learned.includes(text))
    ).toStrictEqual([]);
  });

  it.each([
    ["a memory of the version is about", "Invoice", "entity=e-2"],
    ["a memory of the version relates to", "Ada Lovelace", "entity=e-3"],
    [
      "another source's disagreeing memory relates to",
      "Grace Hopper",
      "entity=e-4",
    ],
  ])("opens on the Memories page the entity %s", async (_how, name, opens) => {
    await shown([], { learned: { "u-1@2": handbookLearned } });
    await press("Handbook");
    const link = [...document.querySelectorAll("a")].find(
      (each) => each.textContent === name
    );
    await act(async () => {
      link?.click();
      await Promise.resolve();
    });
    await settle();

    expect(document.body.textContent).toContain(
      `Memories page ?store=shared&${opens}`
    );
  });

  it("says when the Brain learned nothing from a version, shows nothing for one core answers none of, and says why core refused", async () => {
    await shown([], {
      learned: {
        "u-1@2": { memories: [], entities: [], next: null },
        "c-1@1": "The Brain is busy.",
      },
    });
    await press("Handbook");
    const nothing = learnedSection();
    await press("Version 1");
    const none = learnedSection();
    await press("Board minutes");
    const refused = learnedSection() ?? "";

    expect({
      nothing,
      none,
      refused: {
        why: refused.includes("The Brain is busy."),
        again: refused.includes("Try again"),
      },
    }).toStrictEqual({
      nothing:
        "What the Brain learned from this versionThe Brain hasn't learned anything from this version.",
      none: undefined,
      refused: { why: true, again: true },
    });
  });

  // Erased, or the reader taken off it, since the first page: core answers
  // none alike, and the page says the one thing that is true of both.
  it.each(["erased", "no longer the reader's to read"])(
    "says once, in place of what it showed, that what the Brain learned is no longer theirs to read when a later page answers none (%s)",
    async () => {
      const [added] = handbookLearned.memories;
      await shown([], {
        learned: {
          "u-1@2": {
            ...handbookLearned,
            memories: added === undefined ? [] : [added],
            next: { at: "2026-11-10T09:00:00.000Z", memory: "m-a" },
          },
          "u-1@2#m-a": null,
        },
      });
      await press("Handbook");
      const offered = await pressMore();

      expect({
        offered,
        section: learnedSection(),
        offeredAgain: await pressMore(),
      }).toStrictEqual({
        offered: true,
        section:
          "What the Brain learned from this versionYou can no longer read what the Brain learned from this version.",
        offeredAgain: false,
      });
    }
  );

  it("reads what the Brain learned a page at a time, its counts said to be so far while more follow", async () => {
    const [added] = handbookLearned.memories;
    await shown([], {
      learned: {
        "u-1@2": {
          ...handbookLearned,
          memories: added === undefined ? [] : [added],
          next: { at: "2026-11-10T09:00:00.000Z", memory: "m-a" },
        },
        "u-1@2#m-a": {
          ...handbookLearned,
          memories: [
            {
              part: "added",
              memory: memoryShown("m-c", "Receipts go to Finance", "e-2"),
              rivals: [],
              moreRivals: false,
            },
          ],
        },
      },
    });
    await press("Handbook");
    const first = learnedSection() ?? "";
    const more = [
      ...document.querySelectorAll<HTMLButtonElement>("section button"),
    ].find(
      (each) =>
        each.textContent === "Show more" &&
        each.closest("[data-slot=side-panel]") !== null
    );
    await act(async () => {
      more?.click();
      await Promise.resolve();
    });
    await settle();
    const both = learnedSection() ?? "";

    expect({
      first: first.includes("So far, this version added 1 memory."),
      both: [
        "This version added 2 memories.",
        "Invoices are paid on Fridays",
        "Receipts go to Finance",
      ].every((text) => both.includes(text)),
      more: both.includes("Show more"),
    }).toStrictEqual({ first: true, both: true, more: false });
  });
});
