import { createBrainClient } from "@grasp-os/brain";
import type {
  BrainClientOptions,
  ClientPack,
  ConversationalRecallRequest,
  RecallPass,
} from "@grasp-os/brain";
import { canUseMeaning } from "@grasp-os/brain/across";
import { packItemTokens, packMemoryTokens } from "@grasp-os/brain/contract";
import type { Pack, Reader, RecallRequest } from "@grasp-os/brain/contract";
import { shippedModel } from "@grasp-os/embed/model-files";
import { log } from "@grasp-os/shared/log";

import { questionVectorOf } from "../embedder.ts";
import { memoryPin, withheldSources } from "./access.ts";
import { memberGroupsOf, readerFor } from "./readers.ts";
import type { Reach, ReaderEnv } from "./readers.ts";
import { questionSchema, saidOf } from "./recall-contract.ts";
import type {
  Recall,
  RecalledItem,
  RecalledMemory,
  RecalledPack,
  RecalledPassages,
} from "./recall-contract.ts";
import { recordAccess, recordPrefix } from "./record-access.ts";
import { sourceKeyOf, sourceRefOf, versionRefOf } from "./source-keys.ts";
import { brain, ownBrainOf } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { checked } from "./validation.ts";

type RecallEnv = BrainEnv &
  ReaderEnv &
  Pick<Env, "EMBEDDER" | "MODEL_FILES" | "RUNTIME_PROFILE">;

/** Whether `vector` is one the Brain takes: finite numbers, not all zero. */
const isUsableVector = (vector: readonly number[]): boolean =>
  vector.length > 0 &&
  vector.every((value) => Number.isFinite(value)) &&
  vector.some((value) => value !== 0);

/**
 * `question`'s vector by core's question embedder, for the Brain to
 * search by meaning too. Without a telling word or an exact part the
 * Brain ignores a vector (`find`), though it still looks up entities
 * such as Will in "Who is Will?". If the embedder fails to give a usable
 * vector in time, the Brain counts the reason for staff and recall goes
 * ahead by words and exact parts. No log names the question or the person.
 */
export const meaningOf = async (
  env: Pick<
    Env,
    | "EMBEDDER"
    | "MODEL_FILES"
    | "DURABLE_OBJECT_JURISDICTION"
    | "RUNTIME_PROFILE"
  >,
  question: string
): Promise<Pick<RecallRequest, "meaning" | "withoutMeaning">> => {
  if (!canUseMeaning(question)) {
    return {};
  }
  const embedded = await questionVectorOf(env, question);
  if (embedded.kind === "vector" && isUsableVector(embedded.vector)) {
    // With the floor measured for the model core ships, the one that
    // embeds its questions and passages.
    return {
      meaning: {
        model: embedded.model,
        vector: embedded.vector,
        floor: shippedModel.meaningFloor,
      },
    };
  }
  if (embedded.kind === "files_missing") {
    // Every recall goes so until the files are there. A deployment without
    // them fails its probe, so a warning per recall would say nothing new.
    // Staff still count each one.
    return { withoutMeaning: "failed" };
  }
  const reason = embedded.kind === "none" ? embedded.reason : "unusable";
  log.warn("brain.recall.without_meaning", { reason });
  return { withoutMeaning: reason };
};

/**
 * What a recall reads as: the person, with their own store (`person`),
 * only with `personal` and not `company`: where its answer reaches them
 * alone; their teams; or the company.
 */
const reachOf = ({ personal, company = false }: Recall): Reach => {
  if (company) {
    return "company";
  }
  return personal ? "person" : "teams";
};

/** What recalls that belong together get done for all of them at once. */
interface Ready {
  member: ReturnType<typeof memberGroupsOf>;
  meaning: ReturnType<typeof meaningOf>;
}

/**
 * The Brain's request of a recall by the member `personId`, as core counts
 * them now: the question checked as the Brain checks it before the
 * embedder sees any of it, and embedded while their reader is read. With
 * `personal`, as the person (`person`: their own store too); without, as
 * their teams (a reader with no person: no `owner` source matches); with
 * `company`, as the company and, of `teams`, those they are in now.
 */
const recallRequestAs = async (
  env: RecallEnv,
  personId: string,
  recall: Recall,
  sources: "search" | "automatic" | "sdk",
  ready: Partial<Ready> = {}
): Promise<{ request: RecallRequest; company?: Reader }> => {
  const { question: asked, budget, asOf, teams } = recall;
  // Code can never ask for memories or have them affect its budget.
  const only = sources === "sdk" ? "passages" : recall.only;
  const question = checked(questionSchema, asked);
  const reach = reachOf(recall);
  const [member, meaning] = await Promise.all([
    ready.member ??
      memberGroupsOf(env, personId, sources === "sdk" ? "sdk" : reach),
    ready.meaning ?? (asOf === undefined ? meaningOf(env, question) : {}),
  ]);
  const reader = readerFor(member, reach, teams);
  const company =
    sources === "automatic" && reach === "person"
      ? readerFor(member, "company")
      : undefined;
  return {
    ...(company && { company }),
    request: {
      question,
      ...(sources === "automatic" && { mode: sources }),
      reader,
      budget,
      ...(only === undefined ? {} : { only }),
      ...(asOf === undefined ? {} : { asOf }),
      ...meaning,
    },
  };
};

/** `items` of a pack, each citing its source as its producer named it. */
const recalledItems = (items: Pack["items"]): RecalledItem[] =>
  items.map(({ source, ...item }) => ({
    source: sourceRefOf(source),
    ...item,
  }));

const clientFor = (env: RecallEnv, personId: string) =>
  createBrainClient((reader): BrainClientOptions => ({
    shared: brain(env),
    own: ownBrainOf(env, reader),
    checked: [recordPrefix],
    stillAllowed: async (records, personal) => {
      const [lostRecords, lostPersonal] = await Promise.all([
        records.length > 0 ? recordAccess(env).withheld(records) : undefined,
        personal.length > 0
          ? withheldSources(env, personId, personal, "deny")
          : undefined,
      ]);
      return (lostRecords?.size ?? 0) === 0 && (lostPersonal?.size ?? 0) === 0;
    },
    onOutcomeError: () => {
      log.warn("brain.recall.outcome_failed", {});
    },
  }));

const packFor = (personId: string, pack: ClientPack): RecalledPack => ({
  ...pack,
  items: recalledItems(pack.items),
  memories: pack.memories.map((memory) => ({
    ...memory,
    source: versionRefOf(memory.source),
    said: saidOf(memory, personId),
  })),
});

const passFor = (
  personId: string,
  { pack, fromOwn, resting, standing }: RecallPass
) => ({
  pack: packFor(personId, pack),
  fromOwn,
  resting: resting.map(({ store, basis }) => memoryPin(store, basis)),
  standing: standing.map(({ store, basis }) => memoryPin(store, basis)),
});
type TurnPass = ReturnType<typeof passFor>;

const turnScope = async (
  env: RecallEnv,
  personId: string,
  personal: boolean
) => {
  const reach = personal ? "person" : "company";
  const current = await memberGroupsOf(env, personId, reach);
  return {
    reader: readerFor(current, reach),
    company: personal ? readerFor(current, "company") : undefined,
  };
};

/** Only the host chooses the audience, stores and embedder. */
export const recallConversationAs = async (
  env: RecallEnv,
  personId: string,
  {
    personal,
    ...request
  }: Omit<
    ConversationalRecallRequest,
    "reader" | "scope" | "embed" | "recordOutcome"
  > & { personal: boolean }
) => {
  const client = clientFor(env, personId);
  const result = await client.recall({
    ...request,
    scope: async () => await turnScope(env, personId, personal),
    embed: async (query) =>
      await meaningOf(env, checked(questionSchema, query)),
    recordOutcome: false,
  });
  if (result.action !== "search") {
    return result;
  }
  return {
    action: result.action,
    ...passFor(personId, result),
    noteOutcome: result.noteOutcome,
  };
};

/** Chat needs both the pack and its private-read and replay dependencies. */
export const recallOwnedAs = async (
  env: RecallEnv,
  personId: string,
  recall: Recall,
  mode: "automatic" | "search" = "search"
): Promise<TurnPass> => {
  const { request, company } = await recallRequestAs(
    env,
    personId,
    recall,
    mode
  );
  return passFor(
    personId,
    await clientFor(env, personId).recallOwned(request, company)
  );
};

/**
 * Several searches of what the company may read, at one moment, in the order
 * of `recalls`. The person's groups are read once. The questions are embedded
 * one after another, the shortest first: the embedder takes one at a time, so
 * asked together the last would spend their `questionVectorMs` in its queue
 * and be looked up without their meaning. Once one gets no answer in time
 * the rest don't wait for theirs.
 */
export const recallCompanyAs = async (
  env: RecallEnv,
  personId: string,
  recalls: readonly Pick<Recall, "question" | "budget" | "asOf">[]
): Promise<TurnPass[]> => {
  const member = memberGroupsOf(env, personId, "company");
  const meanings = new Map<string, Ready["meaning"]>();
  let turn: Ready["meaning"] = Promise.resolve({});
  // What was known at an earlier moment isn't found by meaning (`recallRequestAs`).
  for (const { question } of recalls
    .filter(({ asOf }) => asOf === undefined)
    .toSorted((a, b) => a.question.length - b.question.length)) {
    const before = turn;
    const meaning = (async () => {
      const earlier = await before;
      return earlier.withoutMeaning === "timed_out"
        ? earlier
        : await meaningOf(env, checked(questionSchema, question));
    })();
    meanings.set(question, meaning);
    turn = meaning;
  }
  return await Promise.all(
    recalls.map(async (recall) => {
      const { request } = await recallRequestAs(
        env,
        personId,
        { ...recall, company: true, personal: false },
        "search",
        { member, meaning: meanings.get(recall.question) }
      );
      return passFor(
        personId,
        await clientFor(env, personId).recallOwned(request)
      );
    })
  );
};

export const recallAs = async (
  env: RecallEnv,
  personId: string,
  recall: Recall
): Promise<RecalledPack> => {
  const { request } = await recallRequestAs(env, personId, recall, "search");
  return packFor(personId, await clientFor(env, personId).recall(request));
};

/** The SDK never addresses a personal store or competes with memory hits. */
export const recallPassagesAs = async (
  env: RecallEnv,
  personId: string,
  recall: Recall
): Promise<RecalledPassages> => {
  const { request } = await recallRequestAs(
    env,
    personId,
    { ...recall, personal: false },
    "sdk"
  );
  const pack = await clientFor(env, personId).recallPassages(request);
  return { ...pack, items: recalledItems(pack.items) };
};

/** A passage of a pack as the Brain counts it (`packItemTokens`). */
const itemTokens = (item: RecalledItem): number =>
  packItemTokens({ ...item, source: sourceKeyOf(item.source) });

/** A memory of a pack as the Brain counts it (`packMemoryTokens`). */
const memoryTokens = (memory: RecalledMemory): number =>
  packMemoryTokens({
    ...memory,
    source:
      memory.source === null
        ? null
        : {
            source: sourceKeyOf(memory.source.source),
            version: memory.source.version,
          },
  });

/**
 * The tokens `pack` takes, as the Brain counts them (`packItemTokens`,
 * `packMemoryTokens`): never more than the budget it was packed within.
 */
export const recalledTokens = ({ items, memories }: RecalledPack): number =>
  items.reduce((sum, item) => sum + itemTokens(item), 0) +
  memories.reduce((sum, memory) => sum + memoryTokens(memory), 0);
