import {
  wellFormedString,
  recallQuestionSchema,
  recallBudgetSchema,
  entityIdSchema,
  sourceIdMaxLength,
  memoryIdSchema,
} from "@grasp-os/shared/brain-contract";
import type {
  MemoryId,
  EntityId,
  MemoryAttribute,
} from "@grasp-os/shared/brain-contract";
import { identifierMaxLength } from "@grasp-os/shared/identifier";
import { z } from "zod";

import type { ErasedMemory, Memory, Revision, MemoryType } from "./memories.ts";
import {
  readerSchema,
  listPrefixesMax,
  sourceIdSchema,
  versionSchema,
} from "./sources.ts";
import type { SourceVersionRef, Speaker } from "./sources.ts";

/**
 * Most chunks each way of a recall ranks (words, exact): a pack holds at
 * most this many of each, fewer when its budget is spent.
 */
export const recallLimit = 10;

/** Shared subjects sent as ranked links to the personal store. */
export const rankedSubjectsMax = 3 * recallLimit;

/**
 * Most chunks the exact way checks in code for each exact part: of those
 * the reader may read that hold all its words, the likeliest to hold it in
 * a row first (exact.ts `near`), then the newest, then the shortest. A
 * part with more such chunks is capped: what lies past them is unknown,
 * so that part, and only that one, is never reported not found. A capped
 * part can still be missed in a long chunk where its words first appear
 * apart, past 200 likelier ones; the words way still ranks that chunk.
 *
 * Measured on a laptop over 20,000 chunks that each hold every word asked,
 * for the slowest question the limits allow (eight quoted phrases of stop
 * words, 2,000 characters): p50 123 ms, max 132 ms; the same question
 * without its quotes, by the words way alone: p50 128 ms, max 133 ms. What costs
 * is reading the posting lists of up to 16 words that every chunk holds,
 * which the words way did before; the exact way adds no measurable time.
 */
export const exactCandidatesMax = 200;

/** Which model and build made a vector, as the host's embedder says. */
export const embedModelSchema = z.strictObject({
  name: wellFormedString().min(1).max(128),
  build: z.string().regex(/^[0-9a-f]{1,64}$/u),
});
export type EmbedModel = z.infer<typeof embedModelSchema>;

/**
 * The name the store keeps a model's vectors under: the model and its
 * build, so vectors of two builds are never compared.
 */
export const vectorModelNameOf = ({ name, build }: EmbedModel): string =>
  `${name}@${build}`;

/** Most dimensions of a vector. */
export const vectorDimensionsMax = 4096;

/** A vector: finite numbers, never all zero (it has no direction). */
const vectorSchema = z
  .array(z.number())
  .min(1)
  .max(vectorDimensionsMax)
  .refine((vector) => vector.some((value) => value !== 0), {
    message: "Is all zeros",
  });

/**
 * Why the host went ahead without the question's vector though it runs a
 * model: its embedder didn't answer in time (`timed_out`), failed
 * (`failed`) or refused the question (`refused`), or gave a vector the
 * store can't take (`unusable`). A host that runs no model has no reason
 * to give: that is no failure.
 */
export const withoutMeaningReasons = [
  "timed_out",
  "failed",
  "refused",
  "unusable",
] as const;
export type WithoutMeaningReason = (typeof withoutMeaningReasons)[number];

/**
 * A recall: a question, in the reader's words, the reader, how many tokens
 * the pack may hold (`tokensOf`), to read the past, the moment the
 * sources are read as of: what each was then, to the millisecond and
 * including it (for "on a day", the day's last millisecond); and, to
 * search by meaning too, the question's vector (`meaning`) by the host's
 * model and the build that made it, with that model's floor: the least
 * cosine (of the 8-bit codes, -1 to 1) a passage needs to be found by
 * meaning, which the host keeps with the model, as measured for it (the
 * embed package's model files, `meaningFloor`). The store makes no
 * outside call, so the host embeds the question first; without a
 * vector, and always as of a moment, recall is by words and exact parts
 * alone. A host whose model
 * gave no vector it could use says why (`withoutMeaning`), for staff to
 * count (`RecallOverview`); never with a vector, nor as of a moment,
 * when there was no vector to miss.
 *
 * `only` restricts which lists compete for the budget. A passages-only
 * search skips memory lookup. A memories-only search skips passage
 * search and surrounding chunks, keeping the memories' own citations.
 * Only the requested lists can count as matches for `notFound`.
 *
 * `checked` names prefixes excluded from automatic frequency and prose
 * signals. Their readable passages still count toward term coverage.
 */
export const recallRequestSchema = z
  .strictObject({
    question: recallQuestionSchema,
    mode: z.literal("automatic").optional(),
    reader: readerSchema,
    budget: recallBudgetSchema,
    only: z.enum(["memories", "passages"]).optional(),
    asOf: z.date().optional(),
    // Only a two-store search needs evidence for links. The shared
    // search supplies the ids, the personal search matches exact refs.
    links: z
      .union([
        z.literal("shared"),
        z.strictObject({
          prefix: wellFormedString().min(1).max(identifierMaxLength),
          ranked: z.array(entityIdSchema).max(rankedSubjectsMax),
          others: z.array(entityIdSchema),
        }),
      ])
      .optional(),
    meaning: z
      .strictObject({
        model: embedModelSchema,
        vector: vectorSchema,
        floor: z.number().min(-1).max(1),
      })
      .optional(),
    withoutMeaning: z.enum(withoutMeaningReasons).optional(),
    checked: z
      .array(wellFormedString().min(1).max(sourceIdMaxLength))
      .min(1)
      .max(listPrefixesMax)
      .optional(),
  })
  .refine(
    ({ meaning, withoutMeaning }) =>
      meaning === undefined || withoutMeaning === undefined,
    {
      message: "Gives a vector and why it has none",
      path: ["withoutMeaning"],
    }
  )
  .refine(
    ({ asOf, withoutMeaning }) =>
      asOf === undefined || withoutMeaning === undefined,
    {
      message: "Gives why it has no vector for a moment that takes none",
      path: ["withoutMeaning"],
    }
  );
export type RecallRequest = z.infer<typeof recallRequestSchema>;

/** Only the outcome of the host's pack crosses back to the shared store. */
export const recallOutcomeSchema = z.strictObject({
  mode: recallRequestSchema.shape.mode,
  empty: z.boolean(),
  truncated: z.boolean(),
});
export type RecallOutcome = z.infer<typeof recallOutcomeSchema>;

/** Automatic shared recall passes the groups common to everyone. They
 * narrow incidental matches, never extend the reader's access. */
export const findRequestSchema = recallRequestSchema.safeExtend({
  withSnapshot: z.literal(true).optional(),
  companyGroups: readerSchema.shape.groups.optional(),
  // Repeat the memory walk with verified shared ids. Keep its original
  // passage context, but never rank passages a second time.
  linkedMemories: z.literal(true).optional(),
});
export type FindRequest = z.infer<typeof findRequestSchema>;

/**
 * The ways recall searches by (`Brain.recall`): words (its stop words
 * included, over passages and memories), exact parts, the entities the
 * question names and their relations, and meaning.
 */
export const searchWays = ["words", "exact", "entities", "meaning"] as const;
export type SearchWay = (typeof searchWays)[number];

/**
 * One way of recall since the store started: how many recalls searched by
 * it (a way runs only when the question has something for it: telling
 * words, an exact part, or a vector, not as of a moment), how many of
 * those it failed (its search threw, which fails the recall).
 */
export interface WayCounts {
  recalls: number;
  failed: number;
}

/**
 * Recall as staff see it, since the store started (`since`): kept in
 * memory, so gone with the instance, as `stepsFailed`. Counts alone:
 * nothing of a question, a reader or what was found.
 */
export interface RecallOverview {
  since: Date;
  /** Completed packs, including those the host combines across stores. */
  modes: { automatic: number; search: number };
  /** Packs with no passages or memories after ranking and budgeting. */
  empty: number;
  /** Automatic packs cut short by ranking or budget. */
  trimmed: number;
  ways: Record<SearchWay, WayCounts>;
  /** Recalls the host made without the question's vector, by why. */
  withoutMeaning: Record<WithoutMeaningReason, number>;
}

/**
 * How recall found a chunk: as the question wrote one of its IDs or
 * quoted phrases (`exact`); by its telling words in any form
 * (`words`); by its commonest words alone (`stop words`), which say
 * little: a chunk found so is no answer by itself; or by meaning alone
 * (`meaning`): its vector is near the question's and neither other way
 * listed it, so it may share no word with the question (one in another
 * language, say). A chunk several ways found says the first of these.
 */
export type FoundBy = "exact" | "words" | "stop words" | "meaning";

/**
 * An item of a pack: a passage of a version of a source, cited by the
 * source, the version and the passage's place in it (from 0, the same
 * for every read of that version), with its text: the part of the passage
 * that best answers the question, or the whole passage (`whole`) when the
 * budget allowed.
 */
export interface PackItem extends SourceVersionRef {
  evidenceWeek?: string;
  position: number;
  text: string;
  whole: boolean;
  found: FoundBy;
  /** When this version was added, in milliseconds since the epoch. */
  addedAt: number;
  /**
   * When the version this is of was last read where it lives, in
   * milliseconds since the epoch: the latest of its producer's read times
   * (`NewSource.readAt`). Only for a source whose producer said when it
   * read it, such as what an agent read through a connection.
   */
  readAt?: number;
}

/**
 * What a recall found the reader may read, best first, within its budget
 * as `tokensOf` counts it;
 * the parts of the question no passage the reader may read holds
 * (`notFound`: its words, folded, and its IDs and quoted phrases as
 * written), and whether fusion or the budget cut short what was
 * found (`truncated`).
 */
export interface Pack {
  items: PackItem[];
  /**
   * The memories found, best first, by the same fused order as `items`
   * and from the same budget (contract.ts `PackMemory`).
   */
  memories: PackMemory[];
  /** The contested facts among `memories`, each with every side packed. */
  contested: PackContested[];
  notFound: string[];
  truncated: boolean;
}

/**
 * A passage one store found for a recall: its chunk's row in that store,
 * its citation and its text.
 */
export interface FoundPassage extends SourceVersionRef {
  evidenceWeek?: string;
  addedAt: number;
  row: number;
  position: number;
  text: string;
  /**
   * When the version this is of was last read where it lives, in
   * milliseconds since the epoch: the latest of its producer's read times
   * (`NewSource.readAt`). Only for a source whose producer said when it
   * read it, such as what an agent read through a connection.
   */
  readAt?: number;
}

/**
 * A passage with what the words and exact ways order by after their
 * counts: its length in characters (as the store's SQL counts them) and
 * when its version was added, in milliseconds.
 */
export interface OrderedPassage extends FoundPassage {
  length: number;
}

/**
 * What one store found for a recall, before any pack is made of it
 * (`Brain.find`): each way's passages with what they are ordered by, so
 * the lists of several stores merge into the lists one store holding all
 * of them would have found (across.ts `packAcross`). Only what the reader
 * may read, as for `recall`.
 */
export interface Finding {
  /** A local epoch alone cannot validate candidates checked upstream. */
  snapshot?: {
    epoch: string;
    /** Upstream checks include candidates outside the packed budget. */
    revocable: boolean;
    revocableKeys: string[];
  };
  /** Coverage outside the pack counts company passages alone. */
  companyCoverage?: true;
  /** Rows independently admitted outside company scope. */
  restrictedRows?: Set<number>;
  /** Shared reports that require the wider audience, including their disputes. */
  restrictedMemories?: Set<MemoryId>;
  /** Reader confirmations that cannot accompany the company answer. */
  restrictedConfirmations?: Set<MemoryId>;
  /** Names outside the shared rankings, with just their witness ids.
   * Only a hit in the personal rankings needs the full record. */
  otherSubjects?: {
    at: Date;
    witnesses: Map<EntityId, MemoryId>;
    /** Names witnessed only under the company's identity links. */
    companyOnly: Set<EntityId>;
  };
  /** Readable subjects with evidence to recheck on replay. */
  subjects: {
    entity: EntityId;
    linked: EntityId | null;
    evidence: ErasedMemory;
  }[];
  /** Automatic recall counts distinct readable chunks per term before any
   * limit, excluding checked sources. */
  automatic?: { counts: number[]; readerCounts?: number[] };
  /** Automatic recall keeps up to four lists worth of candidates for
   * reranking with the combined frequencies of both stores. */
  words: (OrderedPassage & {
    /** Telling terms in the body alone, before counting the breadcrumb. */
    bodyWords: number;
    words: number;
    stops: number;
    exact: number;
    matches?: { terms: number[]; verbatim: number[] };
  })[];
  /**
   * Explicit search only, when telling words found fewer than `recallLimit`: passages
   * only its stop words find, best first, as many as were missing, with
   * how many of them each holds.
   */
  stopWords: (OrderedPassage & { stops: number })[];
  /**
   * The telling terms held by any readable passage, by index.
   */
  terms: number[];
  /**
   * The candidates for the question's exact parts: each passage among the
   * first `exactCandidatesMax` of a part (`parts`, by index), and those of
   * them whose word index holds it as a phrase (`nearParts`).
   */
  exact: (OrderedPassage & {
    parts: number[];
    nearParts: number[];
    /** Automatic recall counts this part only when the pack shows it. */
    restricted?: boolean;
  })[];
  /** Indexes of exact parts with more than `exactCandidatesMax` readable candidates. */
  capped: number[];
  /**
   * The passages nearest the question's vector, nearest first, with their
   * cosine and when their version was added, which ties are ordered by.
   * The host distinguishes vectors embedded with a breadcrumb without
   * receiving the breadcrumb itself.
   */
  meaning: (FoundPassage & { score: number; contextual: boolean })[];
  /**
   * The memories found: by their statement's words, best first, at most
   * `recallLimit`; along the relations of the entities the question
   * names, requested paths and attributes first, then nearest, at
   * most `recallLimit`; and the other current
   * sides of each contested one found, including possible counterparts
   * of linked one-value facts. Only ranked hits can start a group.
   * Automatic lists also retain the top company reports for the company
   * fallback. The same limit applies after merging.
   */
  memories: {
    words: FoundMemory[];
    meaning: FoundMemory[];
    entities: FoundMemory[];
    rivals: FoundMemory[];
  };
}

/** An ASCII letter or the space: a third of a token each (`tokensOf`). */
const thirdOfAToken = /[A-Za-z ]/u;

/**
 * The tokens `text` counts as in a pack's budget: an estimate, the
 * Brain's own, since it knows no model and makes no outside call. At or
 * above what today's tokenizers give prose in the five languages, and
 * numbers, amounts and IDs; single letters, random letter strings (keys,
 * base64) and rare scripts can count higher on a real tokenizer. A pack
 * never passes its budget as counted here.
 *
 * - An ASCII letter, or a space: a third of a token. A real tokenizer
 *   takes a word of prose, with the space before it, as one token or two:
 *   about four characters a token in English, three to four in Dutch,
 *   German, French and Spanish.
 * - Any other ASCII character (a digit, punctuation, a symbol, a newline
 *   or a tab): a whole token. Dates, amounts, IDs and invoice lines run at
 *   one token per one or two characters; a newline is often a token of
 *   its own. The space alone is cheaper, because a tokenizer joins it to
 *   the word after it.
 * - A character of two bytes in UTF-8 (an accented or Greek or Cyrillic
 *   letter): a token. One of three or four bytes (Chinese, Japanese, an
 *   emoji): a token per byte, as a tokenizer that falls back to bytes
 *   splits a rare one.
 *
 * Rounded up. Checked by hand against how byte-pair tokenizers of today's
 * models cut text (no tokenizer is a dependency): "The invoice is paid." is
 * 8 here and about 5 there; "INV-2024-0042: € 1.250,00" is 24 here and
 * about 15 there; "financiële" is 4 here and 3 there; "請求書" is 9 here
 * and 3 to 6 there.
 */
export const tokensOf = (text: string): number => {
  let thirds = 0;
  let whole = 0;
  for (const character of text) {
    const point = character.codePointAt(0) ?? 0;
    if (point < 0x80) {
      if (thirdOfAToken.test(character)) {
        thirds += 1;
      } else {
        whole += 1;
      }
    } else if (point < 0x8_00) {
      whole += 1;
    } else if (point < 0x1_00_00) {
      whole += 3;
    } else {
      whole += 4;
    }
  }
  return Math.ceil(thirds / 3) + whole;
};

/**
 * The tokens an item takes of a pack's budget: its text and its citation
 * (source, version and place), each by `tokensOf`.
 */
export const packItemTokens = ({
  source,
  version,
  position,
  text,
}: Pick<PackItem, "source" | "version" | "position" | "text">): number =>
  tokensOf(text) + tokensOf(`${source} ${version} ${position}`);

/** Most vectors one put takes. */
export const vectorsPerPutMax = 256;

/** Most chunks one vector search returns. */
export const vectorSearchLimitMax = 50;

/** Most characters of a model's name. */
export const modelNameMaxLength = 256;

const modelNameSchema = wellFormedString().min(1).max(modelNameMaxLength);

/**
 * The embedding model vectors come from, as its caller names it: the
 * model and its build (`name`, one name per build, so codes of two builds
 * are never compared), and the centre its 1-bit codes are taken against,
 * shipped with the model: a vector's bit is set where it is above the
 * centre. The model's first vectors fix its centre and dimensions.
 */
export const vectorModelSchema = z.strictObject({
  name: modelNameSchema,
  centre: z.array(z.number()).min(1).max(vectorDimensionsMax),
});
export type VectorModel = z.infer<typeof vectorModelSchema>;

/** A chunk: its place in a version of a source, from 0. */
export const chunkRefSchema = z.strictObject({
  source: sourceIdSchema,
  version: versionSchema,
  position: z.int().nonnegative(),
});
export type ChunkRef = z.infer<typeof chunkRefSchema>;

/** Vectors of chunks to keep, from one model, each as long as its centre. */
export const vectorsToPutSchema = z
  .strictObject({
    model: vectorModelSchema,
    vectors: z
      .array(
        z.strictObject({
          chunk: chunkRefSchema,
          vector: vectorSchema,
          /**
           * The SHA-256 of the text the vector was made of: kept only if
           * the chunk still holds that text.
           */
          hash: z
            .string()
            .regex(/^[0-9a-f]{64}$/u)
            .optional(),
        })
      )
      .min(1)
      .max(vectorsPerPutMax),
  })
  .refine(
    ({ model, vectors }) =>
      vectors.every(({ vector }) => vector.length === model.centre.length),
    { message: "A vector is not as long as the model's centre" }
  );
export type VectorsToPut = z.infer<typeof vectorsToPutSchema>;

/** A search by meaning: a model's vector of the question, and the reader. */
export const vectorSearchSchema = z.strictObject({
  model: modelNameSchema,
  vector: vectorSchema,
  reader: readerSchema,
  limit: z.int().min(1).max(vectorSearchLimitMax),
});
export type VectorSearch = z.infer<typeof vectorSearchSchema>;

/** A chunk a vector search found, and how near it is: its cosine, -1 to 1. */
export interface FoundChunk extends ChunkRef {
  score: number;
}

/** What a vector search found the reader may read, nearest first. */
export interface VectorsFound {
  chunks: FoundChunk[];
}

// Memories in a recall's pack (recall-memories.ts, pack.ts).

/**
 * How recall found a memory: by its statement's words or meaning, along
 * the relations of an entity the question names (`entities`), at most two
 * steps; or as another side of a contested fact it found (`contested`).
 */
export type MemoryFoundBy = "meaning" | "words" | "entities" | "contested";

/**
 * A memory one store found for a recall, with what its way orders it by,
 * as the way's statement gave them; its passage
 * around its quote (`context`: the chunk of its version holding the
 * quote, or none), and for the entities way how many steps from an
 * entity the question names (0 to 2).
 */
export interface FoundMemory extends Memory {
  evidenceWeek?: string;
  previous?: MemoryId;
  /** Cosine of a statement found by meaning. */
  score?: number;
  /** For a linked one-value fact, its subject in the first store. */
  linkedAbout?: EntityId;
  /** Relations traversed from a linked personal subject, for replay even
   * when the token budget leaves the relations themselves out. */
  via?: ErasedMemory[];
  /** A directed answer must travel with this relation in the same store. */
  bridge?: MemoryId;
  /** Direct answers, then supported paths, then proximity. */
  priority?: number;
  words: number;
  exact: number;
  step: number;
  /** The latest confirmation that counts for this reader is their own. */
  confirmedByReader: boolean;
  context: { position: number; text: string } | null;
}

/**
 * A memory in a pack: its stable id and what it is about, its statement,
 * its source (or writer) to cite, whose word it is, its dates; its quote
 * and the passage around it (`context`) when the budget allowed (null
 * otherwise, when absent or covered at the same citation in automatic recall),
 * whether it is contested, and how it
 * was found.
 */
export interface PackMemory extends Revision {
  evidenceWeek?: string;
  memory: MemoryId;
  about: EntityId;
  attribute: MemoryAttribute | null;
  object: EntityId | null;
  /**
   * What it says, as a kind. An instruction is in a pack only for its
   * writer, as their own (`writer` is the reader): a consumer presents it
   * as an instruction only in that person's own chats.
   */
  type: MemoryType;
  statement: string;
  quote: string | null;
  context: { position: number; text: string } | null;
  source: SourceVersionRef | null;
  writer: string | null;
  speaker: Speaker;
  validFrom: Date | null;
  validUntil: Date | null;
  learnedAt: Date;
  contested: boolean;
  confirmed: boolean;
  found: MemoryFoundBy;
}

/**
 * A contested fact in a pack: an entity's attribute for which the pack
 * holds current memories of more than one lineage saying different
 * things, by their ids, each in `memories`.
 */
export interface PackContested {
  about: EntityId;
  attribute: MemoryAttribute;
  memories: MemoryId[];
}

/**
 * The tokens a memory takes of a pack's budget: its statement, quote and
 * context as held, and its citation (its id and source or writer).
 */
export const packMemoryTokens = ({
  memory,
  statement,
  quote,
  context,
  source,
  writer,
}: PackMemory): number =>
  tokensOf(statement) +
  tokensOf(quote ?? "") +
  tokensOf(context?.text ?? "") +
  tokensOf(
    `${memory} ${source === null ? (writer ?? "") : `${source.source} ${source.version}`}`
  );

/** Named subjects only the other store ranked, at the original read moment. */
export const counterpartsRequestSchema = z.strictObject({
  companyOnly: z
    .array(entityIdSchema)
    .max(4 * recallLimit)
    .optional(),
  companyGroups: readerSchema.shape.groups.optional(),
  reader: readerSchema,
  at: z.date(),
  subjects: z
    .array(z.tuple([entityIdSchema, memoryIdSchema]))
    // A words or meaning hit can name its subject, a graph hit either endpoint.
    .max(4 * recallLimit),
});
export type CounterpartsRequest = z.infer<typeof counterpartsRequestSchema>;
export interface Counterparts {
  restricted?: Set<string>;
  restrictedConfirmations?: Set<MemoryId>;
  subjects: Finding["subjects"];
  rivals: FoundMemory[];
}
