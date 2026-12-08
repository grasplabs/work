import { z } from "zod";

import type { AppDataApi } from "./app-data.ts";
import { appLimits, appPathSegmentPattern } from "./app-limits.ts";
import type { AppReview, AppPreviewApi } from "./app-review.ts";
import type { AppWebhooksApi } from "./app-webhooks.ts";
import { businessProcessSchema } from "./business-processes.ts";
import type { BusinessProcess } from "./business-processes.ts";
import type { CatalogEntryRef } from "./connect.ts";
import type { DataModelChange, DraftDataModel } from "./data-model.ts";
import type { DefinitionPackage } from "./definition-packages.ts";
import type { DiagnosticCategory } from "./diagnostics.ts";
import { defineErrorFamily } from "./errors.ts";
import { identifierSchema } from "./ids.ts";
import type { AppId, BlueprintId } from "./ids.ts";
import type { DeclaredPermission, Permission } from "./permissions.ts";
import type { MemberRole, SubjectMembersApi } from "./subject-members.ts";

// An App's code is a tree of text files, versioned as a whole. Builders
// and their chats' agents write into the App's one shared draft; a builder
// publishes it, which makes it the App's next version and live in one
// step. Versions never change once committed, and one is live: the one
// that runs.

/**
 * A file's path in an App, relative to its root and `/`-separated, such
 * as `src/routes/inbox.tsx` or `server/notes.ts`. No absolute paths, no empty,
 * `.` or `..` segments, no backslashes.
 */
export const appPathSchema = z
  .string()
  .min(1)
  .max(appLimits.pathLength)
  .refine(
    (path) => {
      const segments = path.split("/");
      return (
        segments.length <= appLimits.pathDepth &&
        segments.every((segment) => appPathSegmentPattern.test(segment)) &&
        // Files are keyed by path in plain objects: `__proto__` would be
        // the object's prototype, not a file.
        !Object.hasOwn(Object.prototype, path) &&
        // The modules Grasp generates for an App, as Convex's
        // `_generated/`: never one of its own files, in any case (an
        // App's paths never differ only in case).
        !`${path.toLowerCase()}/`.startsWith("server/_generated/")
      );
    },
    {
      message: `A relative path of at most ${appLimits.pathDepth} names made of letters, digits, _, - and ., none starting with ., and never under server/_generated/, which Grasp generates`,
    }
  );

/** A version of an App: 1 for its first commit, then 2, 3, … */
export const appVersionSchema = z.int().min(1);

/** What a builder gives to create an App. */
export const newAppSchema = z.strictObject({
  name: z.string().trim().min(1).max(appLimits.nameLength),
  description: z.string().max(appLimits.descriptionLength).default(""),
  /**
   * A label for what the App was made from, as its creator gives it,
   * unchecked. An App made from a blueprint (`AppBlueprintsApi.create`)
   * gets the blueprint's ID instead.
   */
  blueprint: identifierSchema.optional(),
});
export type NewApp = z.input<typeof newAppSchema>;

/**
 * Changes to an App's files: a file's new content by path, or null to
 * delete it.
 */
export const fileChangesSchema = z
  .record(appPathSchema, z.string().max(appLimits.fileLength).nullable())
  .refine((changes) => Object.keys(changes).length > 0, {
    message: "At least one file",
  })
  .refine((changes) => Object.keys(changes).length <= appLimits.files, {
    message: `At most ${appLimits.files} files at once`,
  });
export type FileChanges = z.input<typeof fileChangesSchema>;

/** An App in the registry. Times are ISO 8601. */
export interface App {
  id: AppId;
  name: string;
  description: string;
  /**
   * The user who created it: always one of its builders, and whom its
   * triggered runs act for. It never changes; who answers for the App is
   * `responsible`.
   */
  owner: string;
  /**
   * The member who answers for the App: who is asked about it and decides
   * what changes (the prototype's "Owner"). Its owner until a builder names
   * someone else (`AppsApi.update`). It grants nothing: they are someone who
   * could open the App when named.
   */
  responsible: string;
  /**
   * The team or person the App is made for, if a builder said: shown with
   * it, granting nothing. Whom it is open to is its members.
   */
  audience: AppAudience | null;
  /**
   * What the App was made from: the blueprint's ID for an App made from
   * one, otherwise the label its creator gave, if any.
   */
  blueprint: string | null;
  /**
   * The live version, the one that runs; null until its first publish.
   * Until then the App is open to its builders alone; from then on to
   * everyone it is shared with too.
   */
  currentVersion: number | null;
  /** The live version's label (`AppVersion.label`); null while none is live. */
  liveLabel: string | null;
  /**
   * Whether a builder archived it: kept as it was, open to nobody and
   * running nothing until a builder restores it.
   */
  archived: boolean;
  /**
   * The last part of the App's own address under the workspace's
   * (`appLinkSchema`), which opens it for whoever may use it while it is
   * live; null while its builders gave it none.
   */
  link: string | null;
  /**
   * The business process it serves, if one was set: what the UI shows its
   * icon for and groups it by. It grants nothing.
   */
  process: BusinessProcess | null;
  createdAt: string;
}

/** The longest an App's link may be, in characters. */
export const appLinkMaxLength = 48;

/**
 * Every address's first part the workspace already has, its pages' and
 * core's own: no App's link may take one, so a link never stands for a
 * page, nor a page for a link. Each new top-level page joins it, which
 * its test holds the web app's routes to (web's app-own-links.test.ts).
 */
export const reservedAppLinks: ReadonlySet<string> = new Set([
  "activity",
  "agents",
  "api",
  "apps",
  "assets",
  "brain",
  "chat",
  "chat-link",
  "chats",
  "connect-microsoft",
  "connections",
  "connectors",
  "decisions",
  // A guest's home (apps/web/src/routes/guest.tsx).
  "guest",
  "inbox",
  "interview",
  "kit",
  "knowledge",
  "links",
  "members",
  "models",
  "notifications",
  "onboarding",
  "rpc",
  "settings",
  "setup",
  "sign-in",
  "staff",
  "waiting",
  "workflows",
]);

/**
 * An App's link, the last part of its address: lower-case letters and
 * digits, single dashes between them, at most {@link appLinkMaxLength},
 * and none the workspace already has (`reservedAppLinks`).
 */
export const appLinkSchema = z
  .string()
  .max(appLinkMaxLength)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
  .refine((link) => !reservedAppLinks.has(link), {
    message: "The workspace has a page at that address.",
  });

/**
 * Why an integration is one of an App's: it holds a permission on a
 * connection to it, or a builder added it by hand.
 */
export type AppIntegrationReason = "permission" | "added";

/**
 * A catalog entry an App works with (`AppIntegrationsApi.list`): never
 * which connection, nor whose.
 */
export type AppIntegration = CatalogEntryRef & {
  /** Both, when it is added and held. */
  why: AppIntegrationReason[];
};

/**
 * The integrations an App works with: those it holds a permission on a
 * connection to, which its code asked for, and those its builders added
 * by hand for what it needs besides (`added`). Adding one grants nothing
 * and connects nothing: it is what the App is shown with until its code
 * asks for it.
 */
export interface AppIntegrationsApi {
  /** For anyone with a role in the App: catalog order is the page's. */
  list: (app: string) => Promise<AppIntegration[]>;
  /** Adds one by hand, for its builders; adding it again changes nothing. */
  add: (app: string, entry: CatalogEntryRef) => Promise<void>;
  /** Takes one added by hand off, for its builders; its permissions stay. */
  remove: (app: string, entry: CatalogEntryRef) => Promise<void>;
}

/** One committed version of an App. */
export interface AppVersion {
  /** What it is a version of, as drafts and versions name it. */
  kind: "app";
  app: AppId;
  /** Its ID within the App, counting up from 1. */
  version: number;
  /**
   * What people call it, `YY.MM.N` (@grasp-os/shared/release-id): given
   * the first time it goes live, and kept; null for one never live.
   */
  label: string | null;
  /** The version it was committed on; null for the first. */
  parent: number | null;
  /** SHA-256 of the version's files, which identifies them exactly. */
  tree: string;
  files: number;
  /** The user who published it. */
  author: string;
  createdAt: string;
}

/**
 * The chat's agent, as the one that wrote a version or asked for a
 * permission: the workspace agent, the person it acted for, and the chat
 * (in that person's Workspace object) it acted in.
 */
export interface AgentProposer {
  type: "agent";
  agentId: string;
  onBehalfOf: string;
  workspaceId: string;
  chatId: string;
}

/**
 * What an App's current version offers people: whether it has pages to
 * open (file routes under `src/routes/`). None while it has no current
 * version.
 */
export interface AppContents {
  /** The current version; null while it has none. */
  version: number | null;
  pages: boolean;
}

/**
 * How the reader reaches an App: their own (they made it or answer for
 * it), shared with them by name, or the company's (shared with a team of
 * theirs, or open to them as an admin, who manages every App).
 */
export type AppReach = "mine" | "shared" | "company";

/** An App as `AppsApi.list` gives it, with its current version's contents. */
export interface AppOverview {
  app: ViewedApp;
  contents: AppContents;
  reach: AppReach;
  /**
   * Where its current version's picture is read (`appPicturePath`); null
   * while that version has none, whatever an older one has.
   */
  picture: string | null;
}

// One picture of each App's published version, for its card (core's
// app-pictures.ts). Its type is told by its bytes. No SVG: it can carry
// script. No GIF: a card shows one still picture.

/** The types an App's picture may be, told by its header. */
export const appPictureTypes = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;
export type AppPictureType = (typeof appPictureTypes)[number];

/** Largest picture of an App version, in bytes: 2 MB. */
export const appPictureMaxBytes = 2 * 1024 * 1024;

/** The most pixels an App's picture may be on either side. */
export const appPictureMaxPixels = 4000;

/** The path App versions' pictures are served under (`appPicturePath`). */
export const appPicturesPrefix = "/api/app-pictures/";

/**
 * Where the page reads picture `picture` of `version` of App `app`, as a
 * signed-in member who may open the App: an image of its type, kept by
 * their browser, since a picture taken again has a new ID and so a new
 * path. Not found for anyone else, and once the version names another.
 */
export const appPicturePath = (
  app: string,
  version: number,
  picture: string
): string =>
  `${appPicturesPrefix}${encodeURIComponent(app)}/${version}/${encodeURIComponent(picture)}`;

/** An App's files by path. */
export type AppFiles = Record<string, string>;

/** How a file differs between two versions. */
export type FileDiff =
  | { path: string; change: "added"; after: string }
  | { path: string; change: "deleted"; before: string }
  | { path: string; change: "modified"; before: string; after: string };

/** How something differs from the current version. */
export type ReviewChange = "added" | "modified" | "removed";

/** One row rule, as a draft's changes show it (`AppReview.rowRules`). */
export type ReviewedRowRule =
  | { kind: "owner" }
  | { kind: "person"; field: string }
  | { kind: "team"; field: string }
  | { kind: "role"; role: "builder" | "user" };

/** A table's row rules, as a draft's changes show them. */
export interface TableRowRules {
  table: string;
  read: ReviewedRowRule[] | null;
  write: ReviewedRowRule[] | null;
}

/**
 * A problem a build found in an App's code: where it is, what found it,
 * how bad it is, and a fix when the check suggests one. What an agent
 * repairs from.
 */
export interface BuildDiagnostic {
  /** The App file; null when it is about the App as a whole. */
  file: string | null;
  /** 1-based; null when it is about the whole file. */
  line: number | null;
  /** 1-based, when the check knows it. */
  column?: number;
  /**
   * What found it: a TypeScript error code (`TS2322`), a lint rule
   * (`no-debugger`), a class check (`design/no-restyle`), or a compiler
   * stage (`imports`, `compile`).
   */
  rule?: string;
  /** What kind of problem it is, from a closed set (`diagnosticCategory`). */
  category: DiagnosticCategory;
  severity: "error" | "warning";
  message: string;
  /** A change that would fix it, when the check suggests one. */
  fix?: string;
}

/**
 * How one build of a saved version went:
 * - `ok`: built.
 * - `failed`: it doesn't build; `diagnostics` says why.
 * - `none`: the version has no files of this kind.
 * - `error`: the build couldn't run (the compiler unreachable or out of
 *   CPU) or didn't finish in time; `error` says so. It runs again at its
 *   first use.
 */
export interface SavedBuild {
  status: "ok" | "failed" | "none" | "error";
  diagnostics: BuildDiagnostic[];
  /**
   * Why a build couldn't run, with `error`; or why pages were checked
   * only in part (`standIn`).
   */
  error?: string;
  /**
   * Pages checked against stand-ins for the references their server code
   * generates, because it doesn't build or register: never `ok` (`error`
   * when nothing else failed, `failed` when something did), with why in
   * `error`. Check again once the server code registers.
   */
  standIn?: true;
  /**
   * `failed` on the App's packages, not its code (the package builder's
   * refusal, for good or for now, or no answer from it): told as a
   * refusal of the draft, never kept with its verdict. The App's object
   * holds what the builder answered (apps/core's src/app-preview.ts).
   */
  packages?: true;
  /**
   * Type-checked without the App's package types, which couldn't be had
   * then (not made yet, the builder or storage unavailable): kept as the
   * verdict, never sealed so. An explicit check checks it again, and
   * publishing refuses it for now (apps/core's src/app-publish.ts).
   */
  typesLater?: true;
}

/** Why an admin revokes a release or holds it: kept in the audit log. */
const releaseReasonSchema = z.string().trim().min(1).max(500);

/** Revoking an App's release (`AppReleasesApi.revoke`): why. */
export const releaseRevocationSchema = z.strictObject({
  reason: releaseReasonSchema,
});
export type ReleaseRevocation = z.input<typeof releaseRevocationSchema>;

/**
 * A legal hold on an App's release (`AppReleasesApi.placeHold`): its name,
 * such as a case reference, which lifting it names again, and why.
 */
export const releaseHoldSchema = z.strictObject({
  hold: identifierSchema,
  reason: releaseReasonSchema,
});
export type ReleaseHold = z.input<typeof releaseHoldSchema>;

/** A legal hold that keeps a release, until an admin lifts it. */
export interface AppReleaseHold {
  hold: string;
  placedAt: string;
}

/**
 * A sealed release of one of an App's versions (spec 16.3), as its admins
 * keep it: whether it was revoked, so it runs no more, and the legal
 * holds that keep it.
 */
export interface AppRelease {
  app: AppId;
  version: number;
  /** SHA-256 of its manifest, which names its code exactly. */
  manifestHash: string;
  sealedAt: string;
  /** When an admin revoked it; null while it may run. */
  revokedAt: string | null;
  /**
   * The App's other versions holding the same code and definition whose
   * releases may still run, newest first: revoking this one revokes them.
   */
  alike: number[];
  /** Its legal holds, oldest first. */
  holds: AppReleaseHold[];
}

/**
 * An App's sealed releases (`apps.releases`): for the organization's own
 * admins, as is each call below.
 */
export interface AppReleasesApi {
  /**
   * The App's sealed releases, newest first, at most 100 from before
   * `before`, with whether each was revoked and its legal holds.
   */
  list: (app: string, before?: number) => Promise<AppRelease[]>;
  /**
   * Revokes a sealed release (`releaseRevocationSchema`): it runs no more,
   * calls already running included, and is kept for good. Audited, with
   * why; revoking it again changes nothing.
   */
  revoke: (app: string, version: number, input: unknown) => Promise<AppRelease>;
  /**
   * Places a legal hold on a sealed release (`releaseHoldSchema`): it is
   * kept until the hold is lifted, however old. Audited, with why; placing
   * the same hold again changes nothing.
   */
  placeHold: (
    app: string,
    version: number,
    input: unknown
  ) => Promise<AppRelease>;
  /** Lifts legal hold `hold` from a release. Audited. */
  releaseHold: (
    app: string,
    version: number,
    hold: string
  ) => Promise<AppRelease>;
}

/** Whom an App is made for: a person or a team of the organization. */
export const appAudienceSchema = z.strictObject({
  type: z.enum(["person", "team"]),
  id: identifierSchema,
});
export type AppAudience = z.infer<typeof appAudienceSchema>;

/**
 * What a builder changes of an App's settings (`AppsApi.update`): any of
 * its name, description, who answers for it, whom it is made for (null
 * for nobody in particular), and the business process it serves (null for
 * none). At least one.
 */
export const appChangesSchema = z
  .strictObject({
    name: newAppSchema.shape.name.optional(),
    description: z.string().max(appLimits.descriptionLength).optional(),
    responsible: identifierSchema.optional(),
    audience: appAudienceSchema.nullable().optional(),
    process: businessProcessSchema.nullable().optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, {
    message: "At least one setting",
  });
export type AppChanges = z.input<typeof appChangesSchema>;

/** Someone who may answer for an App (`AppsApi.answerers`). */
export interface AppAnswerer {
  id: string;
  name: string;
}

/**
 * Code to create Apps from: a version of an App its builders marked,
 * which whoever has a role in the App and builds creates from, or one the
 * release ships, which everyone who builds creates from. Times are
 * ISO 8601.
 */
export interface Blueprint {
  id: BlueprintId;
  /** Its App's name and description as it was marked. */
  name: string;
  description: string;
  /** The App and version it was marked from; null for a built-in. */
  app: AppId | null;
  version: number | null;
  /** Who marked it; null for a built-in. */
  markedBy: string | null;
  markedAt: string;
  /** What each App created from it asks for, each waiting for an admin. */
  permissions: DeclaredPermission[];
}

/** What a builder gives to create an App from a blueprint. */
export const fromBlueprintSchema = newAppSchema.pick({
  name: true,
  description: true,
});
export type FromBlueprint = z.input<typeof fromBlueprintSchema>;

/**
 * An App created from a blueprint: its first version holds the
 * blueprint's code, and `permissions` are requests, waiting for
 * an admin, for what the blueprint declares (`Blueprint.permissions`).
 * Nothing else comes with it: no data, no settings, no runs, no members.
 */
export interface CreatedFromBlueprint {
  app: App;
  version: AppVersion;
  permissions: Permission[];
}

/**
 * A built-in blueprint's newer code, offered to an App created from it
 * (`AppBlueprintsApi.update`): merged, file by file, over the App's latest
 * version (`over`), from the blueprint's code the App last took (`from`)
 * to the blueprint's code now (`to`). A file only the blueprint changed
 * takes its change; one only the App's builders changed keeps theirs; one
 * both changed keeps theirs and is listed in `conflicts`. The App's
 * definition merges as a whole the same way (`definition`, the SHA-256 of
 * the blueprint's now; `definitionConflict` when both changed it), and
 * its config and schema follow it. Nothing is written until a builder
 * accepts it.
 */
export interface BlueprintUpdate {
  blueprint: string;
  from: string;
  to: string;
  /** The SHA-256 of the blueprint's definition now, which `to` goes with. */
  definition: string;
  over: number;
  /** How the merged files differ from version `over`'s. */
  changes: FileDiff[];
  /** Paths both changed, kept as the App has them, sorted. */
  conflicts: string[];
  /**
   * Whether both changed the definition, each otherwise: the App's is
   * kept, whether or not the code generated from the two differs (a
   * change of stable IDs alone changes none).
   */
  definitionConflict: boolean;
}

/** What a builder accepts of a `BlueprintUpdate`: exactly what they saw. */
export const acceptedUpdateSchema = z.strictObject({
  to: z.string().regex(/^[0-9a-f]{64}$/u),
  definition: z.string().regex(/^[0-9a-f]{64}$/u),
  over: appVersionSchema,
});
export type AcceptedUpdate = z.input<typeof acceptedUpdateSchema>;

/** Blueprints: code to create Apps from. */
export interface AppBlueprintsApi {
  /**
   * The blueprints the person may see, newest first: those of the Apps
   * they have a role in, and, if they build, the built-ins.
   */
  list: () => Promise<Blueprint[]>;
  /** Marks a version of the App as a blueprint. Its builders. */
  mark: (app: string, version: number) => Promise<Blueprint>;
  /** Stops offering a blueprint. Its App's builders. */
  unmark: (blueprint: string) => Promise<void>;
  /** Creates an App of the person's own from a blueprint. */
  create: (
    blueprint: string,
    input: FromBlueprint
  ) => Promise<CreatedFromBlueprint>;
  /**
   * The newer code of the built-in the App was created from, merged over
   * its latest version; null when there is none. Its builders.
   */
  update: (app: string) => Promise<BlueprintUpdate | null>;
  /**
   * Commits the update the builder saw as the App's next version, never
   * live: a builder restores it from History as the draft
   * (`VersionsApi.restore`) and publishes it. Its builders.
   */
  acceptUpdate: (app: string, accepted: AcceptedUpdate) => Promise<AppVersion>;
}

/**
 * The App registry and each App's code. An App is open to its owner, the
 * organization's admins and the people and teams it is shared with
 * (`members`): its users call what its pages use, its builders the
 * rest.
 */
/**
 * An App as the person asking lists or opens it, with their own role in
 * it, as core decides it for every call they make: a `builder` changes
 * it, a `user` works in it. A page offers changes only to its builders;
 * core refuses anyone else all the same. Grasp staff are builders of every
 * App here, as admins are.
 */
export interface ViewedApp extends App {
  role: MemberRole;
}

export interface AppsApi {
  create: (app: NewApp) => Promise<App>;
  /** The Apps the person has a role in, oldest first, each with that role. */
  list: () => Promise<ViewedApp[]>;
  get: (app: string) => Promise<ViewedApp>;
  /** The pages and workflows of the App's current version. */
  contents: (app: string) => Promise<AppContents>;
  /**
   * The Apps `list` gives, each with what `contents` says of it and how
   * the person reaches it, in one read: the Apps page's tiles in their
   * tabs, each App's pages its pages.
   */
  overview: () => Promise<AppOverview[]>;
  /**
   * The App's definition package: its current sealed release and the
   * workflow versions it binds, as portable source without secrets. For
   * its builders; audited.
   */
  definition: (app: string) => Promise<DefinitionPackage>;
  /**
   * Gives the App its own link (`appLinkSchema`), or takes it off with
   * `null`, for its builders: refused with `app.link_taken` when another
   * App has it, and `app.invalid_link` for one it can't be. Audited. The
   * link opens the App only while it is live.
   */
  setLink: (app: string, link: string | null) => Promise<App>;
  /**
   * Keeps `image` as the picture of the App's current, published
   * `version` while it has none (`app.conflict` once it has); editors
   * only. A PNG, JPEG or WebP within {@link appPictureMaxBytes} and
   * {@link appPictureMaxPixels}, else `app.picture_invalid`. Answers
   * `appPicturePath`.
   */
  setPicture: (
    app: string,
    version: number,
    image: Uint8Array
  ) => Promise<string>;
  /**
   * The App link `link` opens, for the person: only one that is live
   * and that they may use; any other is answered as no App at all
   * (`app.not_found`), so a link tells nothing of an App they can't open.
   */
  openLink: (link: string) => Promise<{ app: AppId }>;
  /**
   * Archives the App, for its builders: nobody opens its pages or calls
   * it, its triggers stop, and its unfinished runs are cancelled, each
   * audited. Its data, members and grants are kept for `restore`.
   */
  archive: (app: string) => Promise<App>;
  /**
   * Resets every record of an App for good, for the organization's
   * admins, never builders, confirmed by the App's `name`
   * as it is now (`app.reset_name_mismatch`). Its current version's
   * schema is applied to the empty store in the same transaction.
   * Audited as `store.reset`, with how many records each table held.
   */
  resetData: (app: string, name: string) => Promise<void>;
  /**
   * Restores an archived App, for its builders: refused with
   * `app.stops_pending` while runs it started are still being stopped.
   */
  restore: (app: string) => Promise<App>;
  /**
   * Changes the App's settings (`AppChanges`), for its builders; audited
   * as `app.updated`. Refused with
   * `app.conflict` when someone changed the same settings since they were
   * read.
   */
  update: (app: string, changes: AppChanges) => Promise<App>;
  /**
   * Removes an archived App, for its owner or an admin of the organization;
   * audited as `app.removed`. Refused with
   * `app.remove_unarchived` until it is archived, and `app.stops_pending`
   * while runs it started are still being stopped. Its stores and their
   * records, and the workflows it doesn't own, stay; its grants, members
   * and bindings end. Afterwards it is answered as an App that isn't there.
   */
  remove: (app: string) => Promise<void>;
  /**
   * Who may answer for the App now, by ID and name (no email): each current
   * member of the organization core would accept as `responsible`, those
   * it is shared with through a team too. For whoever may name them: its
   * builders.
   */
  answerers: (app: string) => Promise<AppAnswerer[]>;
  /**
   * What publishing the App's draft would change against its live
   * version, and whether its checks pass (`AppReview`), to review
   * before publishing it at the revision this names (`DraftsApi.publish`).
   */
  review: (app: string) => Promise<AppReview>;
  /**
   * The data model of the App's draft, from its definition, and what
   * publishing the draft does to the App's records.
   */
  dataModel: (app: string) => Promise<DraftDataModel>;
  /**
   * Changes the definition in the App's draft by `operation` (an
   * operation of `@grasp-os/sdk/definition`, or a few made as one), or
   * writes it whole (`{ op: "setDefinition", definition }`, an
   * `AppDefinition` of `@grasp-os/runtime`), over `revision`, the one the
   * person read (`draft.conflict` once the draft moved past it, as
   * `drafts.write`): the model after it, the plan, and what this change
   * alone does (`change`), or the problem, which changed nothing. Its
   * `grasp.config.ts` and `server/schema.ts` are always what it
   * generates; its other files are written with `drafts.write`. With
   * `preview`, nothing is saved: what it would do, to show first. Not for
   * an archived App.
   */
  define: (
    app: string,
    revision: number,
    operation: unknown,
    preview?: boolean
  ) => Promise<DataModelChange>;
  readonly releases: AppReleasesApi;
  readonly members: SubjectMembersApi;
  readonly blueprints: AppBlueprintsApi;
  readonly integrations: AppIntegrationsApi;
  readonly webhooks: AppWebhooksApi;
  readonly data: AppDataApi;
  readonly preview: AppPreviewApi;
}

/** Why a call to the App registry was refused. */
export const appErrors = defineErrorFamily({
  "app.invalid": "That isn't a valid request for an App.",
  "app.not_found": "This App no longer exists, or it isn't shared with you.",
  "app.member_invalid": "This App can't be shared with this person.",
  "app.responsible_invalid":
    "Choose someone in your company who can open this App.",
  "app.audience_invalid":
    "An App can only be shared with a person or a team in your company.",
  "app.integrations_full":
    "This App already has the most connectors it can have. Remove one to add another.",
  "app.share_unreadable":
    "This App uses data this person isn't allowed to see, such as someone else's mailbox, so it can't be shared with them.",
  "app.guest_sources":
    "This App reads company data, from a connection or the Brain, so it can't be shared with a guest.",
  "app.guest_outside":
    "This App keeps what people outside the company send it, through an email address or a webhook, so it can't be shared with a guest. It can still be shared with people in the company.",
  "app.unreadable":
    "This App uses data you aren't allowed to see, so you can't open it. Ask the person who shared it.",
  "app.blueprint_not_found": "This blueprint no longer exists.",
  "app.version_not_found": "This version of the App no longer exists.",
  "app.too_large":
    "This App would be too large. Ask Grasp in the chat to make it smaller.",
  "app.conflict": "Someone else changed this App at the same time. Try again.",
  "app.not_running": "This App hasn't been published yet.",
  "app.link_taken": "Another App already uses this link. Choose another.",
  "app.invalid_link":
    "This link can't be used. Use lowercase letters, digits and single dashes, up to 48 characters.",
  "app.archived": "This App is archived. Someone who builds it can restore it.",
  "app.remove_unarchived": "Archive the App before removing it.",
  "app.publish_unfinished":
    "Your changes were only partly published. Publish again to finish.",
  "app.reset_name_mismatch":
    "Type the App's name exactly as it is to reset its data.",
  "app.remove_forbidden":
    "Only the App's owner or an admin can remove this App.",
  "app.stops_pending":
    "This App is still shutting down after it was archived. Try restoring it again in a few minutes.",
  "app.failed":
    "This App ran into a problem. Try again, and if it keeps happening, tell the person who built it.",
  "app.answer_invalid":
    "This App ran into a problem. Tell the person who built it.",
  "app.no_workflows":
    "An App holds no workflows of its own, nor code under workflows/. Build an independent workflow with tools.workflowBuild, add it to the App's permissions with addPermission (permission.workflow) and bind it under that alias with bindWorkflow.",
  "app.generated_file":
    "grasp.config.ts and server/schema.ts are the code Grasp generates from the App's definition, which is no file: change it with the definition tools (addTable, addField, changeField, renameField, renameTable, setAccess, addIndex, addPermission, renameFunction and their remove counterparts), never by writing them.",
  "app.definition_invalid":
    "The App's definition, from which its grasp.config.ts and server/schema.ts are generated, isn't valid.",
  "app.definition_outdated":
    "This App has to be published again after a Grasp update. Someone who builds it can do that.",
  "app.draft_failed":
    "The changes don't pass their checks yet. Ask Grasp in the chat to fix them, then publish.",
  "app.preview_outdated":
    "The App changed since this preview opened. Reload the page.",
  "app.picture_invalid":
    "Choose a PNG, JPEG or WebP image of up to 2 MB and 4000 pixels on each side.",
  "app.preview_side_effect":
    "This doesn't work in a preview: it can't use connections, other Apps, workflows or the Brain. Publish the App to try it.",
});

/**
 * The most an App's error carries to its caller besides its code (its
 * details: the version, the method and the App's own message), as UTF-8
 * JSON, in bytes. The App's message is cut to fit, never sent whole: an
 * error reaches a page, which is held to what it may receive whatever
 * the App throws.
 */
export const appErrorDetailsBytes = 16 * 1024;
