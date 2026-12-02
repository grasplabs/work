/**
 * Makes and rotates the sign-in broker's `RELAY_SIGNING_KEY`, which lives
 * in each stage's 1Password Environment and reaches the router through
 * the account's Secrets Store (scripts/store-secrets.ts, Deploy platform):
 *
 *   node scripts/relay-signing-key.ts new > key.json
 *   node scripts/relay-signing-key.ts <add|promote|drop> < current.json > next.json
 *
 * Each step reads the set as it is on stdin and writes the next one on
 * stdout, never to argv or a log (relay-signing-key-lib.ts says what each
 * step does). A rotation is `add`, Deploy platform, five minutes; then
 * `promote`, Deploy platform, ten minutes; then `drop`, Deploy platform.
 */
import { readFileSync } from "node:fs";

import { rotate, rotationSteps } from "./relay-signing-key-lib.ts";
import type { RotationStep, SigningKeySet } from "./relay-signing-key-lib.ts";

const [step] = process.argv.slice(2);
const isStep = (value: string | undefined): value is RotationStep =>
  rotationSteps.some((each) => each === value);
if (!isStep(step)) {
  throw new Error(
    `Usage: node scripts/relay-signing-key.ts <${rotationSteps.join("|")}>`
  );
}

// SAFETY: the set this script wrote before, as 1Password keeps it.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
const current = (
  step === "new" ? undefined : JSON.parse(readFileSync(0, "utf-8"))
) as SigningKeySet | undefined;

process.stdout.write(`${JSON.stringify(await rotate(step, current))}\n`);
