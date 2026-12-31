/**
 * Makes and rotates the sign-in broker's `RELAY_SIGNING_KEY`. Each stage's
 * 1Password Environment keeps its own, under that plain name, made
 * separately; Deploy platform copies it into the account's Secrets Store
 * (scripts/deploy/store-secrets.ts), where only the router reads it.
 *
 * Each step reads the set as it is on stdin and writes the next one on
 * stdout, so a private key never lands in a file, argv or a log: pipe it
 * to the clipboard and paste it into the Environment, e.g. on macOS
 *
 *   node scripts/deploy/relay-signing-key.ts new | pbcopy
 *   pbpaste | node scripts/deploy/relay-signing-key.ts add | pbcopy
 *
 * A rotation: `add`, Deploy platform, wait a few minutes; `promote`,
 * Deploy platform, wait ten minutes; `drop`, Deploy platform
 * (relay-signing-key-lib.ts says why).
 */
import { readFileSync } from "node:fs";

import { relaySigningKeySetSchema } from "@grasp-os/shared/sign-in-broker";

import { rotate, rotationSteps } from "./relay-signing-key-lib.ts";
import type { RotationStep } from "./relay-signing-key-lib.ts";

const [step] = process.argv.slice(2);
const isStep = (value: string | undefined): value is RotationStep =>
  rotationSteps.some((each) => each === value);
if (!isStep(step)) {
  throw new Error(
    `Usage: node scripts/deploy/relay-signing-key.ts <${rotationSteps.join("|")}>`
  );
}

const current =
  step === "new"
    ? undefined
    : relaySigningKeySetSchema.parse(JSON.parse(readFileSync(0, "utf-8")));

process.stdout.write(`${JSON.stringify(await rotate(step, current))}\n`);
