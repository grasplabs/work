import {
  adminCommandPath,
  adminCommandPurpose,
} from "@grasp-os/shared/admin-command";
import {
  adminKickoffPath,
  adminKickoffPurpose,
} from "@grasp-os/shared/admin-kickoff";
import {
  adminSnapshotPath,
  adminSnapshotPurpose,
} from "@grasp-os/shared/admin-snapshot";
import {
  adminSummaryPath,
  adminSummaryPurpose,
} from "@grasp-os/shared/admin-summary";
import {
  aiStatusReportPath,
  aiStatusReportPurpose,
} from "@grasp-os/shared/ai-status-report";
import {
  brainActionPath,
  brainActionPurpose,
  brainErasurePath,
  brainErasurePurpose,
  brainReportPath,
  brainReportPurpose,
} from "@grasp-os/shared/brain-report";
import {
  onboardingSummaryPath,
  onboardingSummaryPurpose,
} from "@grasp-os/shared/onboarding-summary";
import {
  adminDeckPath,
  adminDeckPurpose,
} from "@grasp-os/shared/opportunity-deck";
import { platformUpdateSignatureHeader } from "@grasp-os/shared/platform-change";
import {
  connectVersionPath,
  connectVersionPurpose,
  provisionProbePath,
  provisionProbePurpose,
} from "@grasp-os/shared/provision-probe";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import { signerFor } from "./admin-signing.ts";
import { auditedDuring, routed } from "./sign-in.ts";
import { adminCallSecret } from "./test-env.ts";

// Who core takes a signed request from. Every call of the admin's refuses
// one the admin didn't sign for that call and this company, and records
// nothing. And which secret each kind of request is checked against
// (src/http/console-signed.ts): the admin's calls against the admin call
// secret alone, the deployer's probes against the auth secret alone. A
// signature that checks out is answered otherwise than a forged one: read,
// or refused only for its body's shape.

/** Every path the admin signs for, with its purpose. */
const adminCalls = [
  [adminCommandPath, adminCommandPurpose],
  [adminKickoffPath, adminKickoffPurpose],
  [adminSnapshotPath, adminSnapshotPurpose],
  [adminSummaryPath, adminSummaryPurpose],
  [aiStatusReportPath, aiStatusReportPurpose],
  [brainReportPath, brainReportPurpose],
  [brainActionPath, brainActionPurpose],
  [brainErasurePath, brainErasurePurpose],
  [onboardingSummaryPath, onboardingSummaryPurpose],
  [adminDeckPath, adminDeckPurpose],
] as const;

const body = JSON.stringify({ sentAt: new Date().toISOString() });

/** `sent`, posted to `path` with `signature`. */
const post = async (
  path: string,
  signature: string | null,
  coreEnv: Env,
  sent = body
): Promise<Response> => {
  const headers = new Headers({ "content-type": "application/json" });
  if (signature !== null) {
    headers.set(platformUpdateSignatureHeader, signature);
  }
  const response = await routed(
    path,
    { method: "POST", headers, body: sent },
    coreEnv
  );
  await response.text();
  return response;
};

/**
 * Whether `path` took the signature for `purpose` from `secret`: answered
 * otherwise than a signature from no secret at all is.
 */
const takes = async (
  path: string,
  purpose: string,
  secret: string,
  coreEnv: Env = env
): Promise<boolean> => {
  const purposeSignature = await signerFor(purpose, secret)(body);
  const [signed, forged] = await Promise.all([
    post(path, purposeSignature, coreEnv),
    post(path, "0".repeat(64), coreEnv),
  ]);
  return signed.status !== forged.status;
};

describe("the admin's calls to core", () => {
  it.each(adminCalls)(
    "refuses %s unsigned, forged, signed for another call or for another company, and records nothing",
    async (path, purpose) => {
      const signatures = [
        null,
        "not hex",
        "0".repeat(64),
        await signerFor(purpose, "another-company's-admin-call-secret")(body),
        ...(await Promise.all(
          adminCalls
            .filter(([, other]) => other !== purpose)
            .map(async ([, other]) => await signerFor(other)(body))
        )),
      ];
      const statuses: number[] = [];
      const events = await auditedDuring(async () => {
        const responses = await Promise.all(
          signatures.map(async (each) => await post(path, each, env))
        );
        statuses.push(...responses.map(({ status }) => status));
      });

      expect({ statuses, events }).toStrictEqual({
        statuses: signatures.map(() => 401),
        events: [],
      });
    }
  );
});

describe("the secrets core checks signed requests against", () => {
  it.each(adminCalls)(
    "takes the admin's call to %s signed from the admin call secret, never from the auth secret",
    async (path, purpose) => {
      expect({
        adminCall: await takes(path, purpose, adminCallSecret()),
        auth: await takes(path, purpose, env.BETTER_AUTH_SECRET),
      }).toStrictEqual({ adminCall: true, auth: false });
    }
  );

  it.each([
    [provisionProbePath, provisionProbePurpose],
    [connectVersionPath, connectVersionPurpose],
  ])(
    "answers the deployer's probe at %s signed from the auth secret, never from the admin call secret",
    async (path, purpose) => {
      const answered = async (secret: string) => {
        const response = await post(
          path,
          await signerFor(purpose, secret)(body),
          env
        );
        return response.headers.get("cache-control") === "no-store";
      };
      expect({
        auth: await answered(env.BETTER_AUTH_SECRET),
        adminCall: await answered(adminCallSecret()),
      }).toStrictEqual({ auth: true, adminCall: false });
    }
  );

  it("takes the previous admin call secret while the client's secrets rotate, and not once it's gone", async () => {
    const previous = adminCallSecret();
    const rotating: Env = {
      ...env,
      ADMIN_CALL_SECRET: "the-next-admin-call-secret-of-32-chars",
      ADMIN_CALL_SECRET_PREVIOUS: previous,
    };
    const rotated: Env = {
      ...env,
      ADMIN_CALL_SECRET: "the-next-admin-call-secret-of-32-chars",
    };

    expect({
      whileRotating: await takes(
        adminSummaryPath,
        adminSummaryPurpose,
        previous,
        rotating
      ),
      afterwards: await takes(
        adminSummaryPath,
        adminSummaryPurpose,
        previous,
        rotated
      ),
      next: await takes(
        adminSummaryPath,
        adminSummaryPurpose,
        "the-next-admin-call-secret-of-32-chars",
        rotated
      ),
    }).toStrictEqual({ whileRotating: true, afterwards: false, next: true });
  });

  it.each(adminCalls)(
    "refuses the admin's call to %s on a core with no admin call secret, as one on its own premises, or an empty one",
    async (path, purpose) => {
      const { ADMIN_CALL_SECRET: _secret, ...unset } = env;
      // Signed from the empty secret, which anyone could.
      expect({
        unset: await takes(path, purpose, "", unset),
        empty: await takes(path, purpose, "", {
          ...env,
          ADMIN_CALL_SECRET: "",
        }),
      }).toStrictEqual({ unset: false, empty: false });
    }
  );
});

describe("the company's staff access switch", () => {
  const sentAt = new Date().toISOString();
  const staff = { email: "sam@grasp.example" };

  it.each([
    [aiStatusReportPath, aiStatusReportPurpose, { sentAt }],
    [onboardingSummaryPath, onboardingSummaryPurpose, { sentAt }],
    [brainReportPath, brainReportPurpose, { sentAt, staff }],
    [
      brainActionPath,
      brainActionPurpose,
      { sentAt, staff, action: { type: "rebuild_words" } },
    ],
    [
      brainErasurePath,
      brainErasurePurpose,
      { sentAt, staff, lookup: { kind: "person", id: crypto.randomUUID() } },
    ],
  ])(
    "leaves %s answering while it is off: how Grasp runs the service, naming nobody",
    async (path, purpose, asks) => {
      onTestFinished(async () => {
        await env.DB.prepare(
          "DELETE FROM org_settings WHERE kind = 'staff_access'"
        ).run();
      });
      await env.DB.prepare(
        "INSERT INTO org_settings (kind, value, updated_at) VALUES ('staff_access', '{\"on\":false}', 0)"
      ).run();
      const sent = JSON.stringify(asks);
      const signature = await signerFor(purpose)(sent);

      await expect(post(path, signature, env, sent)).resolves.toHaveProperty(
        "status",
        200
      );
    }
  );
});
