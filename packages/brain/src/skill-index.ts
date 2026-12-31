import { withinTime } from "@grasp-os/shared/deadline";
import { z } from "zod";

import type { BrainBucket } from "./bucket.ts";
import { currentReadMax, listPageMax, vectorModelNameOf } from "./contract.ts";
import type {
  IndexedSkill,
  SkillList,
  SkillListRequest,
  SkillSelection,
  SkillSelectionRequest,
} from "./contract.ts";
import { fileKeyOf } from "./files.ts";
import { readableSql, withheldSourcesSql } from "./reader-sets.ts";
import {
  homeMetaFrom,
  meetsSkillNeeds,
  skillNeedsFrom,
} from "./skill-needs.ts";
import { skillFrontmatterOf, skillsSelectedMax } from "./skills.ts";
import { cosineOf, fineOf } from "./vectors.ts";
import { indexSkillWords } from "./word-index.ts";
import { termsOf } from "./words.ts";

const strings = z.array(z.string());
const toolNames = z.object({ tools: strings });

/** Replace the old card even if the replacement no longer declares one.
 * The current pointer owns the card and the card owns its FTS row. */
export const indexSkill = (
  sql: SqlStorage,
  row: number,
  source: string,
  text: string
): boolean => {
  if (!source.startsWith("skill:")) {
    return false;
  }
  sql.exec("DELETE FROM skill_cards WHERE source = ?", source);
  const card = skillFrontmatterOf(text);
  if (card === null || !source.endsWith(`:${card.name}`)) {
    return false;
  }
  const triggers = strings.safeParse(card.triggers).data ?? [];
  const tags = strings.safeParse(card.tags).data ?? [];
  const tools = [
    ...new Set([
      ...(strings.safeParse(card.tools).data ?? []),
      ...(toolNames.safeParse(card.requires).data?.tools ?? []),
    ]),
  ];
  sql.exec(
    `INSERT INTO skill_cards
      (version_row, source, title, summary, triggers, tools, tags, requirements, home, added_at)
      SELECT row, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, added_at FROM source_versions WHERE row = ?1`,
    row,
    source,
    card.name,
    card.description,
    JSON.stringify(triggers),
    JSON.stringify(tools),
    JSON.stringify(tags),
    JSON.stringify(card.requires) ?? null,
    JSON.stringify(card.home) ?? null
  );
  indexSkillWords(sql, row);
  return true;
};

interface CardRow extends Record<string, SqlStorageValue> {
  source: string;
  version: number;
  added_at: number;
  title: string;
  summary: string;
  requirements: string | null;
  home: string | null;
}

interface ScoredRow extends CardRow {
  tools: string;
  hits: number;
  vector: ArrayBuffer | null;
  inverse_length: number | null;
}

const visible = `
  CROSS JOIN source_versions v ON v.row = c.version_row
  CROSS JOIN current_versions live ON live.source = c.source AND live.version_row = v.row
  WHERE v.reader_set IN (SELECT reader_set FROM readable)
    AND v.row NOT IN (SELECT version_row FROM erasing_versions)
    AND (?4 IS NULL OR c.source NOT IN (${withheldSourcesSql(4)}))
    AND EXISTS (SELECT 1 FROM json_each(?1) p WHERE substr(c.source,1,length(p.value)) = p.value)`;

const bindings = (
  { reader, prefixes }: SkillListRequest,
  withheld?: ReadonlySet<string>
) => [
  JSON.stringify(prefixes),
  reader.person,
  JSON.stringify(reader.groups),
  withheld === undefined ? null : JSON.stringify([...withheld]),
];

interface PendingSkill extends Record<string, SqlStorageValue> {
  row: number;
  source: string;
  file: string;
}

/** Never replace an edit or resurrect an erasure while R2 was in flight. */
export const finishSkill = (
  storage: DurableObjectStorage,
  { row, source, file }: PendingSkill,
  text: string
) => {
  storage.transactionSync(() => {
    const { sql } = storage;
    const pending = sql
      .exec(
        `SELECT 1 FROM current_versions live
      JOIN source_versions v ON v.row = live.version_row
      LEFT JOIN skill_cards c ON c.version_row = v.row
      WHERE live.source = ? AND v.row = ? AND v.file = ? AND c.title IS NULL`,
        source,
        row,
        file
      )
      .toArray();
    if (pending.length > 0) {
      indexSkill(sql, row, source, text);
    }
  });
};

/** Instruction files have no chunks. Migration 0040 reserves a card for
 * each current skill. On first access read only the outstanding files in
 * bounded batches, independently of the model queue. Never rank a partial
 * set of overrides. A failed read leaves its place for the next request. */
export const prepareSkills = async (
  storage: DurableObjectStorage,
  bucket: BrainBucket,
  request: SkillListRequest
) => {
  const args = bindings(request);
  let after = 0;
  for (;;) {
    const pending = storage.sql
      .exec<PendingSkill>(
        `WITH ${readableSql}
       SELECT c.version_row AS row, c.source, v.file FROM skill_cards c INDEXED BY skill_cards_title_idx
       ${visible} AND c.title IS NULL AND c.version_row > ?5
       ORDER BY c.version_row LIMIT ?6`,
        ...args,
        after,
        currentReadMax
      )
      .toArray();
    const last = pending.at(-1);
    if (!last) {
      return;
    }
    after = last.row;
    // oxlint-disable-next-line no-await-in-loop -- limit simultaneous R2 bodies
    await Promise.all(
      pending.map(async (card) => {
        const text = await withinTime(async () => {
          const object = await bucket.get(fileKeyOf(card.file));
          if (!object) {
            throw new Error("The skill file could not be read. Try again.");
          }
          return await object.text();
        }, 10_000);
        finishSkill(storage, card, text);
      })
    );
  }
};

const columns =
  "c.source, v.version, c.added_at, c.title, c.summary, c.requirements, c.home";
const cardOf = (row: CardRow): IndexedSkill => ({
  source: row.source,
  version: row.version,
  updatedAt: new Date(row.added_at),
  title: row.title,
  summary: row.summary,
  requirements: row.requirements,
  home: row.home,
});

export const listSkillCards = (
  sql: SqlStorage,
  request: SkillListRequest,
  withheld?: ReadonlySet<string>
): SkillList => {
  const { after } = request;
  const rows = sql
    .exec<CardRow>(
      `WITH ${readableSql}
    SELECT ${columns} FROM skill_cards c INDEXED BY skill_cards_page_idx
    ${visible} AND c.title IS NOT NULL
    ${after ? "AND (c.added_at, c.source) < (?, ?)" : ""}
    ORDER BY c.added_at DESC, c.source DESC LIMIT ?`,
      ...bindings(request, withheld),
      ...(after ? [after.addedAt.getTime(), after.source] : []),
      listPageMax + 1
    )
    .toArray();
  return {
    more: rows.length > listPageMax,
    skills: rows.slice(0, listPageMax).map(cardOf),
  };
};

type Match = SkillSelection["skills"][number];

const keepBest = (best: Match[], card: Match) => {
  best.push(card);
  best.sort(
    (a, b) =>
      b.score - a.score ||
      a.title.localeCompare(b.title) ||
      a.source.localeCompare(b.source)
  );
  if (best.length > skillsSelectedMax) {
    best.pop();
  }
};

/** Equal titles are adjacent in the index. Keep at most five matches for
 * the current name and five overall. Even an eligible zero overrides a
 * lower scope. No corpus statistics depend on unreadable teams. */
export const selectSkillCards = (
  sql: SqlStorage,
  request: SkillSelectionRequest,
  personal: boolean,
  builtInSkillPrefix?: string,
  withheld?: ReadonlySet<string>
): SkillSelection => {
  const { task, meaning, prefixes } = request;
  const terms = termsOf(task).telling;
  const query =
    meaning && terms.length > 0 ? fineOf(meaning.vector) : undefined;
  const named = new Set(task.match(/[\w-]+(?:\.[\w-]+)*/gu));
  const scoreOf = (row: ScoredRow) => {
    const cosine =
      query &&
      row.vector?.byteLength === query.fine.length &&
      row.inverse_length !== null
        ? cosineOf(query, {
            fine: new Int8Array(row.vector),
            inverseLength: row.inverse_length,
          })
        : undefined;
    const semantic =
      cosine !== undefined && meaning && cosine >= meaning.floor
        ? (1 + cosine) / 2
        : 0;
    const tool =
      named.size > 0 &&
      strings.parse(JSON.parse(row.tools)).some((name) => named.has(name));
    return row.hits + semantic + (tool ? terms.length + 1 : 0);
  };
  const held = request.held.map(({ provider, tools }) => ({
    provider,
    tools: new Set(tools),
  }));
  const shipped = new Set(request.shipped);
  const rows = sql.exec<ScoredRow>(
    `WITH ${readableSql}
    SELECT ${columns}, c.tools,
      CASE WHEN c.model = ?5 THEN c.vector END AS vector, c.inverse_length,
      (SELECT count(*) FROM json_each(?6) term
       WHERE EXISTS (SELECT 1 FROM skill_words WHERE rowid = c.version_row AND skill_words MATCH term.value)) AS hits
    FROM skill_cards c INDEXED BY skill_cards_title_idx
    ${visible} AND c.title IS NOT NULL AND c.title NOT IN (SELECT value FROM json_each(?7))
    ORDER BY c.title`,
    ...bindings(request, withheld),
    meaning ? vectorModelNameOf(meaning.model) : null,
    JSON.stringify(terms.map(({ forms }) => forms)),
    JSON.stringify(request.overrides)
  );
  const skills: Match[] = [];
  const overrides: string[] = [];
  const group: Match[] = [];
  let title: string | undefined;
  let priority = prefixes.length;
  const flush = () => {
    for (const match of group) {
      keepBest(skills, match);
    }
    group.length = 0;
  };
  for (const row of rows) {
    if (
      builtInSkillPrefix !== undefined &&
      row.source.startsWith(builtInSkillPrefix) &&
      !shipped.has(row.title)
    ) {
      continue;
    }
    const needs = skillNeedsFrom(
      row.requirements === null ? undefined : JSON.parse(row.requirements)
    );
    const home = homeMetaFrom(
      row.home === null ? undefined : JSON.parse(row.home)
    );
    if (!home || home.only || !needs || !meetsSkillNeeds(held, needs)) {
      continue;
    }
    if (title !== row.title) {
      flush();
      ({ title } = row);
      priority = prefixes.length;
      if (personal) {
        overrides.push(title);
      }
    }
    const rank = prefixes.findIndex((prefix) => row.source.startsWith(prefix));
    if (rank > priority) {
      continue;
    }
    if (rank < priority) {
      group.length = 0;
      priority = rank;
    }
    const score = scoreOf(row);
    if (score > 0) {
      keepBest(group, { ...cardOf(row), score });
    }
  }
  flush();
  return { skills, overrides };
};
