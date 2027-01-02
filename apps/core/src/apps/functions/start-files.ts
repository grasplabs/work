import { declaredBindings, schemaHash } from "@grasp-os/runtime/host";
import { fileErrors } from "@grasp-os/shared/app-files";
import { appErrors } from "@grasp-os/shared/apps";
import { actorOf } from "@grasp-os/shared/audit";
import type { AppId } from "@grasp-os/shared/ids";
import { roleErrors } from "@grasp-os/shared/roles";
import { drizzle } from "drizzle-orm/d1";

import { outboxedWhere } from "../../audit/outbox.ts";
import { memberOf } from "../../auth/identity.ts";
import { storeFiles } from "../../data-stores/data-stores.ts";
import type { StartFiles } from "../../workflows/start-files.ts";
import { functionRoles } from "../access.ts";
import type { Release } from "../versions/releases.ts";

// The App files an App's start may hand its run: a page's start
// (GRA-885) and its server code's, an action's made as it runs and a
// commit's dispatched later (GRA-976). Those of the App's own store, each
// read as the person the start acts for may read it at the moment it is
// read: their organization role and their roles in the App read again
// then, never taken from the call, under the release of the App version
// whose code made the start, through a files resource that release
// declares with `read`, as the page's own download of it would be
// (apps/pages/file-route.ts). Anything else, a file still uploading, another
// person's unattached upload, a record they no longer see or a person no
// longer a member, answers `file.not_found`, the same however it isn't
// theirs.

/**
 * The App files a start acting for `principal` through App `app` may hand
 * its run, under `release` (the release of the App version whose page
 * or code made the start): none an App without a store keeps.
 */
export const appStartFiles = (
  env: Env,
  principal: string,
  app: AppId,
  /** The release, loaded only once a start holds a file. */
  release: Release | (() => Promise<Release>),
  /**
   * What chose the files, for the audit log: the App's page, its
   * action's code or its commit's, and the agent whose call made it, if
   * any. The person stays who the start acts for.
   */
  via: {
    readonly kind: "page" | "action" | "commit";
    readonly agent: string | null;
  }
): StartFiles => {
  let loaded = typeof release === "function" ? undefined : release;
  // Loaded once, by whichever of the files read at once asks first.
  let loading: Promise<Release> | undefined;
  const releaseOf = async (): Promise<Release> => {
    if (typeof release !== "function") {
      return release;
    }
    loading ??= release();
    loaded = await loading;
    return loaded;
  };
  // Who uploaded each file read, for its audit event.
  const owners = new Map<string, string>();
  // Whether the person is one of Grasp's staff, as each read found them:
  // the audit log names them so.
  let staff = false;
  return {
    read: async (fileId) => {
      const { app: declared, store } = await releaseOf();
      const readable = declaredBindings(declared, "files").flatMap((resource) =>
        resource.operations.includes("read") ? [resource.alias] : []
      );
      if (store === null || readable.length === 0) {
        throw fileErrors.create("file.not_found");
      }
      // Who they are now: a person removed since the call reads nothing.
      const member = await memberOf(env, principal);
      if (member === undefined) {
        throw fileErrors.create("file.not_found");
      }
      const { role } = member;
      ({ staff } = member);
      // Their roles in the App now: someone with none left reads nothing,
      // refused as any file that isn't theirs, never as the App.
      let roles: Awaited<ReturnType<typeof functionRoles>>;
      try {
        // A temporary outage is not evidence that the file is missing.
        roles = await functionRoles(
          env,
          { userId: principal, role },
          app,
          "retry"
        );
      } catch (error) {
        if (
          appErrors.codeOf(error) !== undefined ||
          roleErrors.codeOf(error) !== undefined
        ) {
          throw fileErrors.create("file.not_found");
        }
        throw error;
      }
      const { storeId, stub } = await storeFiles(env, store.storeId);
      const content = await stub.fileReadableThrough(
        storeId,
        {
          principal,
          roles,
          schemaHash: await schemaHash(declared.schema),
        },
        fileId,
        readable
      );
      owners.set(content.id, content.ownerId);
      return {
        id: content.id,
        name: content.name,
        type: content.mimeType,
        size: content.size,
        chunks: content.chunks.map(({ key, sha256 }) => ({ key, sha256 })),
      };
    },
    // Each copy is a disclosure into a run, never folded into another. A
    // statement of the admitting batch, never run on its own: asked only
    // once its file was read, so its release is loaded.
    sent: (file, runId, workflowId, admitted) =>
      outboxedWhere(
        drizzle(env.DB),
        {
          actor: actorOf({ userId: principal, staff }),
          action: "file.sent_to_run",
          target: { type: "file", id: file.id },
          detail: {
            app,
            store: loaded?.store?.storeId ?? "",
            workflow: workflowId,
            run: runId,
            uploadedBy: owners.get(file.id) ?? "",
            via: via.kind,
            ...(via.agent === null ? {} : { agent: via.agent }),
          },
        },
        admitted
      ),
  };
};
