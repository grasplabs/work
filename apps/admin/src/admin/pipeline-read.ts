/**
 * What the admin reads of the deploy pipeline, through the deployer
 * (src/deployer.ts): its answer, for the staff member whose Access token
 * the gate verified. A refusal means that token no longer verifies where
 * the deployer reads, or a query its schema refuses, which the page shows
 * as a failed read, as any other.
 */
import "@tanstack/react-start/server-only";
import type { ReadAnswer, ReadQuery } from "@grasp-os/shared/deployer";

import { deployer } from "../deployer.ts";

/** What `query` answers, for the staff member Access token `token` names. */
export const pipelineRead = async <Query extends ReadQuery>(
  env: Env,
  token: string,
  query: Query
): Promise<ReadAnswer<Query>> => {
  const read = await deployer(env).read(token, query);
  if ("refused" in read) {
    throw new Error(`The deployer refused the read: ${read.refused}`);
  }
  return read.answer;
};
