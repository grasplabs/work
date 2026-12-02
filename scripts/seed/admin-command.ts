/**
 * A command to the local stack's onboarding, as Grasp's admin delivers it
 * (apps/admin's src/clients/commands.ts), and the snapshot it reads back:
 * each signed with the key derived from the local core's admin call secret,
 * which `.dev.vars` holds, for that purpose alone. A local stack takes
 * them without the router's secret. For the seeds and the lab only:
 * nothing but core on this machine is asked.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  adminCommandPath,
  adminCommandPurpose,
} from "@grasp-os/shared/admin-command";
import type { AdminCommand } from "@grasp-os/shared/admin-command";
import {
  adminSnapshotPath,
  adminSnapshotPurpose,
  adminSnapshotSchema,
} from "@grasp-os/shared/admin-snapshot";
import type { AdminSnapshot } from "@grasp-os/shared/admin-snapshot";
import { hkdfHmacKey } from "@grasp-os/shared/client-secrets";
import { toHex } from "@grasp-os/shared/encoding";
import { platformUpdateSignatureHeader } from "@grasp-os/shared/platform-change";

/** Core as `vp run dev` runs it. */
const localCore = "http://localhost:8787";

/** Where the local core's secrets are. */
const devVars = path.resolve(import.meta.dirname, "../../apps/core/.dev.vars");

/** The staff member Access would have let into the admin. */
const defaultStaff = "staff@grasp.test";

/** The local core's admin call secret, from its `.dev.vars`. */
const localAdminCallSecret = async (): Promise<string> => {
  const vars = await readFile(devVars, "utf-8");
  const line = vars
    .split("\n")
    .find((each) => each.startsWith("ADMIN_CALL_SECRET="));
  const secret = line?.slice("ADMIN_CALL_SECRET=".length).trim() ?? "";
  if (secret === "") {
    throw new Error(`No ADMIN_CALL_SECRET in ${devVars}`);
  }
  return secret.replaceAll(/^"|"$/gu, "");
};

/** Posts `body` to `route` on the local core, signed for `purpose`. */
const signedPost = async (
  route: string,
  purpose: string,
  body: string
): Promise<Response> => {
  const key = await hkdfHmacKey(await localAdminCallSecret(), purpose, [
    "sign",
  ]);
  const signature = toHex(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))
    )
  );
  return await fetch(`${localCore}${route}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [platformUpdateSignatureHeader]: signature,
    },
    body,
  });
};

/** Gives `command` to the local stack's onboarding as `staffEmail`; throws when core doesn't apply it. */
export const adminCommand = async (
  command: AdminCommand,
  staffEmail = defaultStaff
): Promise<void> => {
  const response = await signedPost(
    adminCommandPath,
    adminCommandPurpose,
    JSON.stringify({
      id: randomUUID(),
      ...command,
      staff: { email: staffEmail },
      issuedAt: new Date().toISOString(),
    })
  );
  if (!response.ok) {
    throw new Error(
      `${command.type} wasn't applied (${response.status}): ${await response.text()}`
    );
  }
  await response.body?.cancel();
};

/** The local stack's onboarding as the admin reads it. */
export const adminSnapshot = async (
  staffEmail = defaultStaff
): Promise<AdminSnapshot> => {
  const response = await signedPost(
    adminSnapshotPath,
    adminSnapshotPurpose,
    JSON.stringify({
      sentAt: new Date().toISOString(),
      staff: { email: staffEmail },
    })
  );
  if (!response.ok) {
    throw new Error(`The snapshot wasn't read (${response.status})`);
  }
  return adminSnapshotSchema.parse(await response.json());
};
