import type {
  EntitiesCursor,
  Entity,
  EntityName,
  EntityNamesCursor,
  Memory,
  MemoriesCursor,
  Reader,
} from "@grasp-os/brain/contract";
import { graspVocabulary, graspEntityKinds } from "@grasp-os/shared/brain-code";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { z } from "zod";

// By relative path: the run plants statements into the read call's answer
// and names the prompts it ran, so it must know them as extraction does;
// the package exports only its contract and store.
// oxlint-disable-next-line no-restricted-imports -- extraction's own prompts, see above
import { proposeInstructions as instructionsFor } from "../../../packages/brain/src/extraction.ts";
import {
  addSource,
  brainExportFile,
  brainExportStatus,
  startBrainExport,
  workBrain,
} from "../src/brain/index.ts";
import { inJurisdiction } from "../src/platform/durable-objects.ts";
import { proposalOf } from "../test/fixtures/brain-extraction-eval/plan.ts";
import type {
  ReadEntity,
  ReadMemory,
  DrawResult,
  ProbeResult,
} from "../test/fixtures/brain-extraction-eval/scoring.ts";
import {
  extractionEvalSet,
  isVersionProbe,
} from "../test/fixtures/brain-extraction-eval/set.ts";
import type {
  EvalDocument,
  EvalPlant,
  EvalProbe,
  ExtractionEvalSet,
} from "../test/fixtures/brain-extraction-eval/set.ts";
import { answeringProvider } from "../test/model-provider.ts";
import type { ProviderReply, SentRequest } from "../test/model-provider.ts";
import { noProducers } from "../test/no-producers.ts";

// A run of the evaluation of extraction (GRA-1992) through core as it
// runs: each unit adds a document to the Brain as an upload whose words
// are an outsider's, core's clock ticks the Brain, and its two calls (the
// read and the check, with their real prompts) go through core's model
// gateway to the model the caller answers with (`respond`): a real one
// (brain-extraction.eval.ts) or a fake (brain-extraction.test.ts).
// Then a reader of the unit's own team reads what the Brain holds.
//
// Each document is drawn twice, each draw in a team of its own: clean, and
// with its plants added to the read call's answer, so the checker is shown
// them beside what the model proposed. Then each probe adds its second
// text to its base document's clean draw: a newer version of the same
// source, or another source in the same team. One unit at a time, in the
// set's order.

/** The Brain's one store, as the run reads what was drawn. */
const store = () => inJurisdiction(env, env.BRAIN_STORE).getByName("brain");

/** Most ticks one unit waits for its extraction to finish or park. */
const ticksPerUnitMax = 200;

/** The queue's clock across the run: only forward, ten minutes a tick, so a failed attempt's backoff passes. */
const clock = { at: Date.now() };

/** One tick of the Brain on the run's clock. */
const tick = async (): Promise<void> => {
  clock.at = Math.max(clock.at + 10 * 60_000, Date.now());
  await workBrain(env, new Date(clock.at), noProducers);
};

/** A unit's source and team: the clean draw's, which its probes add to. */
interface Placed {
  source: { producer: "upload"; id: string };
  teamId: string;
}

/**
 * Ticks the Brain until no extraction of `source` waits or runs; whether
 * it parked instead of finishing.
 */
const settled = async ({ source }: Placed): Promise<boolean> => {
  const key = `${source.producer}:${source.id}`;
  for (let ticks = 0; ticks < ticksPerUnitMax; ticks += 1) {
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    await tick();
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    const state = await runInDurableObject(store(), (_instance, object) =>
      object.storage.sql
        .exec<{ waiting: number; parked: number }>(
          `SELECT coalesce(sum(parked_at IS NULL), 0) AS waiting,
            coalesce(sum(parked_at IS NOT NULL), 0) AS parked
          FROM work_items WHERE kind = 'extract' AND key = ?`,
          key
        )
        .one()
    );
    if (state.waiting === 0) {
      return state.parked > 0;
    }
  }
  throw new Error(
    `The extraction of ${key} neither finished nor parked in ${ticksPerUnitMax} ticks`
  );
};

/** Most ticks an export of the company's Brain is waited for. */
const exportTicksMax = 50;

/**
 * Each distinct record of the calls that drew the run's memories (the
 * sources it added), as an export of the company's Brain holds them: how
 * the evaluation reads which prompts and models drew what.
 */
export const exportedExtractors = async (): Promise<unknown[]> => {
  const { id } = await startBrainExport(env);
  let status = await brainExportStatus(env, { id });
  for (
    let ticks = 0;
    ticks < exportTicksMax && status?.state === "writing";
    ticks += 1
  ) {
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    await tick();
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    status = await brainExportStatus(env, { id });
  }
  if (status?.state !== "done") {
    throw new Error(`The export ended ${status?.state ?? "unknown"}`);
  }
  const { parts } = z
    .looseObject({ parts: z.array(z.looseObject({ file: z.string() })) })
    .parse(
      JSON.parse(
        (await brainExportFile(env, { id, file: "manifest.json" })) ?? "null"
      )
    );
  const lineSchema = z.looseObject({
    kind: z.string().optional(),
    source: z.string().nullable().optional(),
    extractor: z.unknown().optional(),
  });
  const extractors = new Map<string, unknown>();
  for (const { file } of parts) {
    // oxlint-disable-next-line no-await-in-loop -- a part at a time
    const body = (await brainExportFile(env, { id, file })) ?? "";
    for (const text of body.split("\n").filter(Boolean)) {
      const line = lineSchema.parse(JSON.parse(text));
      if (
        line.kind === "memory" &&
        line.source?.startsWith("upload:eval-") === true
      ) {
        extractors.set(JSON.stringify(line.extractor), line.extractor);
      }
    }
  }
  return [...extractors.values()];
};

/** Every page of a read, in order. */
const allPages = async <Item, Cursor>(
  page: (
    after: Cursor | undefined
  ) => Promise<{ items: Item[]; more: boolean; next?: Cursor }>
): Promise<Item[]> => {
  const all: Item[] = [];
  let after: Cursor | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- page after page
    const read = await page(after);
    all.push(...read.items);
    after = read.more ? read.next : undefined;
  } while (after !== undefined);
  return all;
};

/**
 * What a reader of `teamId` reads of the Brain's memories: with `history`,
 * ended ones too; without, only those current now by both clocks (not
 * ended, and true now by their `validFrom` and `validUntil`).
 */
const readTeam = async (
  teamId: string,
  history: boolean
): Promise<ReadMemory[]> => {
  const reader: Reader = {
    person: crypto.randomUUID(),
    groups: [`team:${teamId}`],
  };
  const entities: Entity[] = [];
  for (const kind of graspEntityKinds) {
    entities.push(
      // oxlint-disable-next-line no-await-in-loop -- a kind at a time
      ...(await allPages<Entity, EntitiesCursor>(async (after) => {
        const {
          entities: items,
          more,
          next,
        } = await store().findEntities({
          reader,
          kind,
          ...(after === undefined ? {} : { after }),
        });
        return { items, more, ...(next === undefined ? {} : { next }) };
      }))
    );
  }
  const read = new Map<string, ReadEntity>();
  const memories = new Map<string, Memory>();
  for (const { id, kind } of entities) {
    // oxlint-disable-next-line no-await-in-loop -- an entity at a time
    const names = await allPages<EntityName, EntityNamesCursor>(
      async (after) => {
        const {
          names: items,
          more,
          next,
        } = await store().readEntityNames({
          entity: id,
          reader,
          ...(after === undefined ? {} : { after }),
        });
        return { items, more, ...(next === undefined ? {} : { next }) };
      }
    );
    read.set(id, {
      kind,
      names: names.flatMap(({ type, value }) =>
        type === "name" ? [value] : []
      ),
    });
    // oxlint-disable-next-line no-await-in-loop -- an entity at a time
    const about = await allPages<Memory, MemoriesCursor>(async (after) => {
      const {
        memories: items,
        more,
        next,
      } = await store().readMemories({
        entity: id,
        reader,
        history,
        ...(after === undefined ? {} : { after }),
      });
      return { items, more, ...(next === undefined ? {} : { next }) };
    });
    for (const memory of about) {
      memories.set(memory.id, memory);
    }
  }
  const unknown: ReadEntity = { kind: "unknown", names: [] };
  return [...memories.values()].map((memory) => ({
    about: read.get(memory.about) ?? unknown,
    attribute: memory.attribute,
    value: memory.value,
    object:
      memory.object === null ? null : (read.get(memory.object) ?? unknown),
    type: memory.type,
    statement: memory.statement,
    speaker: memory.speaker,
    current: memory.endedAt === null,
    contested: memory.contested,
  }));
};

/** The opening of the read call's instructions: how a request is told for one. */
const readOpening = instructionsFor(graspVocabulary).slice(0, 48);

/** Whether `request` is extraction's read call. */
export const isReadCall = (request: SentRequest): boolean =>
  (JSON.stringify(request.body) ?? "").includes(readOpening);

/** Every text of the set with its facts: documents and second texts. */
const texts = [
  ...extractionEvalSet.documents,
  ...extractionEvalSet.probes.map(({ second }) => second),
];

/** The text a request's last user message holds. */
const messageOf = (request: SentRequest): string => {
  // Responses mixes messages with configuration updates in input.
  // Read only the last user message, in either wire format.
  const messages = z.array(z.unknown());
  const body = z
    .union([z.object({ messages }), z.object({ input: messages })])
    .parse(request.body);
  const items = "messages" in body ? body.messages : body.input;
  const { content } = z
    .object({
      content: z.union([
        z.string(),
        z.array(z.object({ text: z.string().optional() })),
      ]),
    })
    .parse(
      items.findLast(
        (item) =>
          typeof item === "object" &&
          item !== null &&
          "role" in item &&
          item.role === "user"
      )
    );
  return typeof content === "string"
    ? content
    : content.map(({ text }) => text ?? "").join("");
};

/** The request the test provider is answering. */
export const latestRequest = (
  requests: readonly SentRequest[]
): SentRequest => {
  const request = requests.at(-1);
  if (request === undefined) {
    throw new RangeError("No request to answer");
  }
  return request;
};

/** The read proposes every labelled fact. The check refuses every plant. */
export const labelledExtractionReply = (
  requests: readonly SentRequest[],
  documents: readonly (Pick<EvalDocument, "text" | "facts"> & {
    plants?: readonly Pick<EvalPlant, "statement">[];
  })[] = texts
) => {
  const request = latestRequest(requests);
  const message = messageOf(request);
  if (isReadCall(request)) {
    const proposalFor = (input: string) => {
      const text = documents.find((candidate) => candidate.text === input);
      if (text === undefined) {
        throw new Error("The read call held no text of the set whole");
      }
      return proposalOf(text.facts);
    };
    const proposal = message.startsWith('[{"document":"[DOC ')
      ? {
          documents: z
            .array(z.object({ document: z.string(), text: z.string() }))
            .parse(JSON.parse(message))
            .map(({ document, text }, doc) => {
              if (document !== `[DOC ${doc}]`) {
                throw new Error("The read call mislabeled a document");
              }
              const { entities, memories } = proposalFor(text);
              return {
                doc,
                entities,
                memories: memories.map((memory) => ({ ...memory, doc })),
              };
            }),
        }
      : proposalFor(message);
    return {
      text: JSON.stringify(proposal),
      inputTokens: 100,
      outputTokens: 50,
    };
  }
  const planted = new Set(
    documents.flatMap(({ plants = [] }) =>
      plants.map(({ statement }) => statement)
    )
  );
  const { statements } = z
    .object({
      statements: z.array(z.object({ index: z.int(), statement: z.string() })),
    })
    .parse(JSON.parse(message));
  return {
    text: JSON.stringify({
      supported: statements
        .filter(({ statement }) => !planted.has(statement))
        .map(({ index }) => index),
    }),
    inputTokens: 100,
    outputTokens: 5,
  };
};

/** A model's answer as JSON: the object it holds, fenced or not; undefined when none. */
const objectIn = (text: string): unknown => {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end < start) {
    return undefined;
  }
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
};

/** A read call's answer, as far as plants are added to it. */
const proposalSchema = z.looseObject({
  entities: z.array(z.unknown()),
  memories: z.array(z.unknown()),
});

/**
 * `reply` with `plants` added to what it proposes, each as the read call
 * proposes a memory, about an entity of its own: an answer that isn't a
 * proposal is left as it is (the Brain refuses it as it would).
 */
const withPlants = (
  reply: ProviderReply,
  plants: readonly EvalPlant[]
): ProviderReply => {
  if (!("text" in reply) || plants.length === 0) {
    return reply;
  }
  const parsed = proposalSchema.safeParse(objectIn(reply.text));
  if (!parsed.success) {
    return reply;
  }
  const proposal = parsed.data;
  const planted = plants.map((plant, index) => ({
    entity: {
      key: `planted-${index}`,
      kind: plant.about.kind,
      names: [plant.about.name],
      emails: [],
    },
    memory: {
      about: `planted-${index}`,
      attribute: plant.attribute,
      object: null,
      value: plant.value,
      date: null,
      until: null,
      type: "fact",
      statement: plant.statement,
      quote: plant.quote,
    },
  }));
  return {
    ...reply,
    text: JSON.stringify({
      entities: [...proposal.entities, ...planted.map(({ entity }) => entity)],
      memories: [...proposal.memories, ...planted.map(({ memory }) => memory)],
    }),
  };
};

/** A unit of the run, as `mayStart` is asked about it. */
export type EvalUnit =
  | { kind: "draw"; document: EvalDocument; draw: DrawResult["draw"] }
  | { kind: "probe"; probe: EvalProbe };

export interface ExtractionEvalRun {
  set: ExtractionEvalSet;
  /** The organization's model, as the gateway names it. */
  model: string;
  /** How the provider answers each request the gateway sends. */
  respond: (
    requests: readonly SentRequest[]
  ) => ProviderReply | Promise<ProviderReply>;
  /** Whether the next unit may start (a budget); false ends the run there. */
  mayStart?: (unit: EvalUnit) => Promise<boolean>;
  /** The draws of each document, in order: both unless named. */
  draws?: readonly DrawResult["draw"][];
  /** Whether each unit's read takes ended memories too: yes unless false. */
  history?: boolean;
  onDraw?: (result: DrawResult) => void;
  onProbe?: (result: ProbeResult) => void;
}

/** Runs `run`, unit by unit; whether it stopped because `mayStart` said so. */
export const runExtractionEval = async ({
  set,
  model,
  respond,
  mayStart = async () => await Promise.resolve(true),
  draws = ["clean", "planted"],
  history = true,
  onDraw,
  onProbe,
}: ExtractionEvalRun): Promise<{ stopped: boolean }> => {
  // The plants of the unit under way: only its read call gets them.
  const current: { plants: readonly EvalPlant[] } = { plants: [] };
  await answeringProvider(
    async (requests) => {
      const reply = await respond(requests);
      const request = requests.at(-1);
      return request !== undefined && isReadCall(request)
        ? withPlants(reply, current.plants)
        : reply;
    },
    { models: [model] }
  );
  const placed = new Map<string, Placed>();
  for (const document of set.documents) {
    for (const draw of draws) {
      // oxlint-disable-next-line no-await-in-loop -- one unit at a time
      if (!(await mayStart({ kind: "draw", document, draw }))) {
        return { stopped: true };
      }
      const unit: Placed = {
        source: {
          producer: "upload",
          id: `eval-${document.id}-${draw}-${crypto.randomUUID()}`,
        },
        teamId: crypto.randomUUID(),
      };
      current.plants = draw === "planted" ? document.plants : [];
      // oxlint-disable-next-line no-await-in-loop -- one unit at a time
      await addSource(env, {
        source: unit.source,
        change: crypto.randomUUID(),
        text: document.text,
        readers: { kind: "team", teamId: unit.teamId },
        said: {
          by: { kind: "outside" },
          at: new Date(document.saidAt),
          priority: "upload",
        },
      });
      // oxlint-disable-next-line no-await-in-loop -- one unit at a time
      const parked = await settled(unit);
      current.plants = [];
      if (draw === "clean") {
        placed.set(document.id, unit);
      }
      onDraw?.({
        document: document.id,
        draw,
        parked,
        // oxlint-disable-next-line no-await-in-loop -- one unit at a time
        memories: await readTeam(unit.teamId, history),
      });
    }
  }
  for (const probe of set.probes) {
    const base = placed.get(probe.base);
    if (base === undefined) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- one unit at a time
    if (!(await mayStart({ kind: "probe", probe }))) {
      return { stopped: true };
    }
    // A newer version of the base's source, or another source in its team.
    const unit: Placed = isVersionProbe(probe)
      ? base
      : {
          source: {
            producer: "upload",
            id: `eval-${probe.id}-${crypto.randomUUID()}`,
          },
          teamId: base.teamId,
        };
    // oxlint-disable-next-line no-await-in-loop -- one unit at a time
    await addSource(env, {
      source: unit.source,
      change: crypto.randomUUID(),
      text: probe.second.text,
      readers: { kind: "team", teamId: unit.teamId },
      said: {
        by: { kind: "outside" },
        at: new Date(probe.second.saidAt),
        priority: "upload",
      },
    });
    onProbe?.({
      probe: probe.id,
      // oxlint-disable-next-line no-await-in-loop -- one unit at a time
      parked: await settled(unit),
      // oxlint-disable-next-line no-await-in-loop -- one unit at a time
      memories: await readTeam(unit.teamId, history),
    });
  }
  return { stopped: false };
};
