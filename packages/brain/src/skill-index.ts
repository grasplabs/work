import { z } from "zod";

import { listPageMax, vectorModelNameOf } from "./contract.ts";
import type { SkillList, SkillListRequest } from "./contract.ts";
import { readableSql, withheldSourcesSql } from "./reader-sets.ts";
import { skillFrontmatterOf } from "./skills.ts";
import { cosineOf, fineOf } from "./vectors.ts";
import { indexedOf, termsOf } from "./words.ts";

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
      (version_row, source, title, summary, triggers, tools, tags, requirements, home)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
  const { words, stems } = indexedOf(
    [card.name, card.description, ...triggers, ...tags, ...tools].join(" ")
  );
  sql.exec(
    "INSERT INTO skill_words (rowid, terms) VALUES (?, ?)",
    row,
    `${words} ${stems}`
  );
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
  tools: string;
  hits: number;
  vector: ArrayBuffer | null;
  inverse_length: number | null;
}

/**
 * Rank only readable, current cards. Never use global document frequency:
 * a private team's vocabulary must not influence another reader's order.
 * Keep zeroes until the host resolves same-name overrides and permissions.
 */
export const listSkillCards = (
  sql: SqlStorage,
  { reader, prefixes, after, task, meaning }: SkillListRequest,
  withheld?: ReadonlySet<string>
): SkillList => {
  const terms = task === undefined ? [] : termsOf(task).telling;
  const query =
    meaning && terms.length > 0 ? fineOf(meaning.vector) : undefined;
  const named = new Set(task?.match(/[\w-]+(?:\.[\w-]+)*/gu));
  const rows = sql
    .exec<CardRow>(
      `WITH ${readableSql},
    page AS MATERIALIZED (
      SELECT c.version_row, v.version, v.added_at
      FROM skill_cards c JOIN source_versions v ON v.row = c.version_row
      JOIN current_versions live ON live.source = c.source AND live.version_row = v.row
      WHERE v.reader_set IN (SELECT reader_set FROM readable)
        AND v.row NOT IN (SELECT version_row FROM erasing_versions)
        AND (?4 IS NULL OR c.source NOT IN (${withheldSourcesSql(4)}))
        AND EXISTS (SELECT 1 FROM json_each(?1) p WHERE substr(c.source,1,length(p.value)) = p.value)
        AND (?5 IS NULL OR (v.added_at, c.source) < (?5, ?6))
      ORDER BY v.added_at DESC, c.source DESC LIMIT ?7
    )
    SELECT c.source, page.version, page.added_at, c.title, c.summary, c.requirements, c.home, c.tools,
      CASE WHEN c.model = ?8 THEN c.vector END AS vector, c.inverse_length,
      (SELECT count(*) FROM json_each(?9) term
       WHERE EXISTS (SELECT 1 FROM skill_words WHERE rowid = c.version_row AND skill_words MATCH term.value)) AS hits
    FROM page JOIN skill_cards c ON c.version_row = page.version_row
    ORDER BY page.added_at DESC, c.source DESC`,
      JSON.stringify(prefixes),
      reader.person,
      JSON.stringify(reader.groups),
      withheld === undefined ? null : JSON.stringify([...withheld]),
      after?.addedAt.getTime() ?? null,
      after?.source ?? null,
      listPageMax + 1,
      meaning ? vectorModelNameOf(meaning.model) : null,
      JSON.stringify(terms.map(({ forms }) => forms))
    )
    .toArray();
  return {
    more: rows.length > listPageMax,
    skills: rows.slice(0, listPageMax).map((row) => {
      const cosine =
        query &&
        row.vector?.byteLength === query.fine.length &&
        row.inverse_length !== null
          ? cosineOf(query, {
              fine: new Int8Array(row.vector),
              inverseLength: row.inverse_length,
            })
          : undefined;
      // One point per telling word. A named tool beats incidental word
      // overlap. A semantic match breaks ties or can stand on its own.
      const semantic =
        cosine !== undefined && meaning && cosine >= meaning.floor
          ? (1 + cosine) / 2
          : 0;
      const tool =
        named.size > 0 &&
        strings.parse(JSON.parse(row.tools)).some((name) => named.has(name));
      return {
        source: row.source,
        version: row.version,
        updatedAt: new Date(row.added_at),
        title: row.title,
        summary: row.summary,
        requirements: row.requirements,
        home: row.home,
        score: row.hits + semantic + (tool ? terms.length + 1 : 0),
      };
    }),
  };
};
