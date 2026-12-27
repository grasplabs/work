import { currentReadMax } from "@grasp-os/brain/contract";
import type { SkillProposal } from "@grasp-os/brain/contract";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";

import type { SourceRef } from "../../src/brain/index.ts";
import { inJurisdiction } from "../../src/platform/durable-objects.ts";
import { markedText } from "./asked.ts";
import type { Probing } from "./probe.ts";
import { stranger } from "./probe.ts";
import { personalStore } from "./store-access.ts";

// Proposals of skills in the probes: someone else's open draft.

/** A proposal's key: a SHA-256, as hex, of something nobody else proposes. */
export const proposalKey = async (): Promise<string> =>
  [
    ...new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(crypto.randomUUID())
      )
    ),
  ]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/** Someone else's open draft, with a retained example, holding every marker. */
export const strangersProposal = async ({
  markers,
}: Probing): Promise<{ person: string; draft: SkillProposal }> => {
  const person = stranger();
  const source = `run:${crypto.randomUUID()}`;
  const { version } = await personalStore(person).addSource({
    source,
    change: "end",
    text: "Workflow run completed.\n\nSent the report.",
    access: { kind: "owner", person },
  });
  const draft = {
    key: await proposalKey(),
    text: `---\nname: marked\ndescription: ${markedText(markers)}\n---\n${markedText(markers)}\n`,
    restsOn: [{ source, version }],
    draftedAt: new Date(),
  };
  await runInDurableObject(
    inJurisdiction(env, env.BRAIN_STORE).getByName(`person:${person}`),
    (_instance, state) => {
      state.storage.sql.exec(
        `INSERT INTO skill_proposals (key, state, text, rests_on, drafted_at)
        VALUES (?, 'open', ?, ?, ?)`,
        draft.key,
        draft.text,
        JSON.stringify(draft.restsOn),
        draft.draftedAt.getTime()
      );
    }
  );
  return { person, draft };
};

/** The keys of `versions`' sources, at most what one draft is drawn from. */
export const draftedFrom = (
  versions: readonly { source: SourceRef }[]
): string[] =>
  versions
    .slice(0, currentReadMax)
    .map(({ source }) => `${source.producer}:${source.id}`);
