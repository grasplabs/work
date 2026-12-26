import { env } from "cloudflare:workers";
import { z } from "zod";

import { onboardingStore } from "../src/onboarding/store-stub.ts";
import type { ProviderReply } from "./model-provider.ts";

// The drawing's model knows people by neutral labels alone (`P2`), never
// their id (GRA-1084, src/onboarding/work-drawing.ts). The tests' fake
// drawings are written with people's ids, as the test knows them; this
// puts each id the label the prompt gave that person, found by what they
// agreed to, as a model reading the prompt would name them.

/** A drawing's brief, as its prompt gives it between `<data>` and `</data>`. */
const drawingBriefSchema = z.object({
  other_teams: z.array(z.string()),
  lead: z.array(z.string()),
  people: z.array(
    z.object({
      id: z.string(),
      asked_about: z.string().optional(),
      agreed_to: z.array(z.object({ tag: z.string(), record: z.string() })),
    })
  ),
});
type DrawingBrief = z.output<typeof drawingBriefSchema>;

/** Every string in a request's body. */
const stringsOf = (value: unknown): string[] => {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(stringsOf);
  }
  return typeof value === "object" && value !== null
    ? Object.values(value).flatMap(stringsOf)
    : [];
};

/** The brief in a drawing's request; none in any other. */
export const drawingBriefIn = (body: unknown): DrawingBrief | undefined => {
  for (const text of stringsOf(body)) {
    const data = /^<data>\n(?<data>.*)\n<\/data>$/u.exec(text)?.groups?.data;
    const brief = drawingBriefSchema.safeParse(
      data === undefined ? undefined : JSON.parse(data)
    );
    if (brief.success) {
      return brief.data;
    }
  }
  return undefined;
};

/** Facts as one text, whatever their order. */
const factsAs = (facts: readonly { tag: string; record: string }[]): string =>
  JSON.stringify(
    facts.map(({ tag, record }) => `${tag}: ${record}`).toSorted()
  );

/**
 * The label the prompt gave `person`, by what they agreed to, of those not
 * `taken` (people who agreed to the same are told apart by order alone);
 * none when it gave them none.
 */
const labelOf = async (
  people: DrawingBrief["people"],
  person: string,
  taken: ReadonlySet<string>
): Promise<string | undefined> => {
  const input = await onboardingStore(env).drawInput(person);
  if (input === null) {
    return undefined;
  }
  const agreed = factsAs(input.facts);
  return people.find(
    ({ id, agreed_to: told }) => factsAs(told) === agreed && !taken.has(id)
  )?.id;
};

/** The people a drawing's answer names: in its `…by` lists and its numbers' `person`. */
const peopleIn = (value: unknown, key = ""): string[] => {
  if (typeof value === "string") {
    return key === "person" || key.endsWith("by") ? [value] : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((each) => peopleIn(each, key));
  }
  return typeof value === "object" && value !== null
    ? Object.entries(value).flatMap(([name, each]) => peopleIn(each, name))
    : [];
};

/**
 * `reply`, when it answers a drawing's prompt, with every id of someone
 * the prompt lists put as the label it gave them; any other reply as it is.
 */
export const relabelled = async (
  reply: ProviderReply | undefined,
  body: unknown
): Promise<ProviderReply | undefined> => {
  if (reply === undefined || !("text" in reply)) {
    return reply;
  }
  const brief = drawingBriefIn(body);
  if (brief === undefined) {
    return reply;
  }
  const ids = peopleIn(JSON.parse(reply.text));
  let { text } = reply;
  const taken = new Set<string>();
  for (const id of new Set(ids)) {
    // oxlint-disable-next-line no-await-in-loop -- one person at a time
    const label = await labelOf(brief.people, id, taken);
    if (label !== undefined) {
      taken.add(label);
      text = text.replaceAll(`"${id}"`, `"${label}"`);
    }
  }
  return { ...reply, text };
};
