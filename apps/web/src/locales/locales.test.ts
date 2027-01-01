import { setupI18n } from "@lingui/core";
import { parse } from "@messageformat/parser";
import type { Token } from "@messageformat/parser";
import { describe, expect, it } from "vite-plus/test";

// Every language has every message, each one valid ICU, and each keeps the
// English placeholders, select branches and tags: a translation that drops
// `{name}`, a branch or `<0>` breaks the page. The catalogs are read as text: the Lingui plugin
// compiles a `.po` import, and this needs what translators wrote.

interface Entry {
  key: string;
  id: string;
  str: string;
}

const translated = ["de", "nl", "es", "fr"] as const;

const files = import.meta.glob<string>("./*/messages.po", {
  query: "?raw",
  import: "default",
  eager: true,
});

const fieldLine = /^(?<field>msgctxt|msgid|msgstr) (?<value>".*")$/u;
const blankLine = /\n\s*\n/u;
/** A placeholder Lingui had no name for, as `{0}`. */
const numbered = /\{\d+[,}]/u;
const numberedTag = /<\/?\d+\/?>/gu;
/** A language code used as a key, as in `{'de': '…', 'nl': '…'}`. */
const languageKey = /["'](?:en|de|nl|es|fr)["']\s*:/u;
const wholeWords = (text: string): RegExp =>
  new RegExp(
    `(?<!\\p{L})${text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?!\\p{L})`,
    "u"
  );

/**
 * Where German says "du": the interviews, a talk between two; and what the
 * person says to Grasp, in words the app offers them.
 */
const saysDu = [
  "/interview/",
  "../research/",
  "/apps/fix-with-grasp.ts",
  "/brain/opportunity-drafts.ts",
  "/chat/home-starters.ts",
  "/connections/connector-prompts.ts",
  "/routes/_shell.settings.instructions.tsx",
];

const unquote = (quoted: string): string => {
  const value: unknown = JSON.parse(quoted);
  if (typeof value !== "string") {
    throw new TypeError(`Not a quoted string: ${quoted}`);
  }
  return value;
};

/** A block's fields: a field's text continues on the lines that follow it. */
const fieldsOf = (block: string): Record<string, string> => {
  const fields: Record<string, string> = {};
  let field: string | undefined;
  for (const line of block.split("\n")) {
    const { field: named, value } = fieldLine.exec(line)?.groups ?? {};
    if (named !== undefined && value !== undefined) {
      field = named;
      fields[field] = unquote(value);
    } else if (field !== undefined && line.startsWith('"')) {
      fields[field] = `${fields[field] ?? ""}${unquote(line)}`;
    }
  }
  return fields;
};

const catalog = (locale: string): Entry[] => {
  const text = files[`./${locale}/messages.po`];
  if (text === undefined) {
    throw new Error(`No catalog for ${locale}`);
  }
  return text
    .split(blankLine)
    .map((block) => {
      const fields = fieldsOf(block);
      const id = fields.msgid ?? "";
      return {
        key: fields.msgctxt === undefined ? id : `${fields.msgctxt} | ${id}`,
        id,
        str: fields.msgstr ?? "",
      };
    })
    .filter((entry) => entry.id !== "");
};

/** The names a message fills in, and its numbered tags, in a stable order. */
const slots = (message: string): string[] => {
  const names = new Set<string>();
  const walk = (tokens: Token[]): void => {
    for (const token of tokens) {
      if (token.type === "argument" || token.type === "function") {
        names.add(`{${token.arg}}`);
      }
      if (token.type === "plural" || token.type === "select") {
        names.add(`{${token.arg}}`);
        for (const each of token.cases) {
          // A select's branches are the same in every language: one
          // dropped leaves its case in the English words.
          if (token.type === "select") {
            names.add(`{${token.arg}, ${each.key}}`);
          }
          walk(each.tokens);
        }
      }
    }
  };
  walk(parse(message));
  const tags = message.match(numberedTag) ?? [];
  return [...names, ...new Set(tags)].toSorted();
};

const english = catalog("en");

describe("translations", () => {
  it.each(["en", ...translated])(
    "%s gives the two app preview versions distinct accessible names",
    (locale) => {
      const messages = new Map(
        catalog(locale).map(({ key, str }) => [key, str.trim()])
      );
      const draft = messages.get("Draft");
      const live = messages.get("where an App stands | Live");
      expect(draft).toBeTruthy();
      expect(live).toBeTruthy();
      expect(draft).not.toBe(live);
    }
  );

  it.each(translated)(
    "%s has every message, and nothing the English hasn't",
    (locale) => {
      const entries = catalog(locale);
      expect(
        entries
          .filter((entry) => entry.str.trim() === "")
          .map((entry) => entry.key)
      ).toStrictEqual([]);
      expect(entries.map((entry) => entry.key).toSorted()).toStrictEqual(
        english.map((entry) => entry.key).toSorted()
      );
    }
  );

  it.each(translated)(
    "%s keeps every placeholder and tag, in valid ICU",
    (locale) => {
      const broken = catalog(locale).flatMap((entry) => {
        try {
          const want = slots(entry.id).join(" ");
          const got = slots(entry.str).join(" ");
          return want === got
            ? []
            : [`${entry.key}: wants ${want}, has ${got}`];
        } catch (error) {
          return [`${entry.key}: ${String(error)}`];
        }
      });
      expect(broken).toStrictEqual([]);
    }
  );

  it("names every placeholder, so a translator knows what it holds", () => {
    expect(
      english.map(({ key }) => key).filter((key) => numbered.test(key))
    ).toStrictEqual([]);
  });

  it.each([
    ["nl", /(?<!\p{L})(?:u(?!\/)|uw)(?!\p{L})/iu],
    ["es", /(?<!\p{L})(?:[Uu]sted(?:es)?|Elija|Use)(?!\p{L})/u],
  ] as const)("%s speaks to a person informally", (locale, formal) => {
    expect(
      catalog(locale)
        .map(({ str }) => str)
        .filter((str) => formal.test(str))
    ).toStrictEqual([]);
  });

  it.each(translated)(
    "%s holds its own sentence, not every language's at once",
    (locale) => {
      const others = translated
        .filter((other) => other !== locale)
        .map((other) => new Map(catalog(other).map((e) => [e.key, e.str])));
      const mixed = catalog(locale).flatMap((entry) => {
        const looksLikeData =
          /^\s*\{\s*["']/u.test(entry.str) || languageKey.test(entry.str);
        // One word can sit inside another language's ("Diagram" in
        // "Diagramme", "Un admin" in "Un administrador"), and Spanish may only
        // add its "¿"; another language's sentence, as whole words, beside
        // more words, cannot. The plain substring test comes first: building
        // a pattern for every message of every language took seconds.
        const holdsAnother = others.some((other) => {
          const theirs = other.get(entry.key)?.trim() ?? "";
          return (
            /\s/u.test(theirs) &&
            entry.str.includes(theirs) &&
            wholeWords(theirs).test(entry.str) &&
            /\p{L}/u.test(entry.str.replace(theirs, ""))
          );
        });
        return looksLikeData || holdsAnother ? [entry.key] : [];
      });
      expect(mixed).toStrictEqual([]);
    }
  );

  it("phrases a single participant in French without plural agreement", () => {
    const id =
      "{inTeam, plural, one {# of {all} takes part} other {# of {all} take part}}";
    const entry = catalog("fr").find((each) => each.id === id);
    if (entry === undefined) {
      throw new Error(`Missing French message for ${id}`);
    }
    const fr = setupI18n({
      locale: "fr",
      messages: { fr: { [id]: entry.str } },
    });
    expect({
      none: fr._(id, { all: 5, inTeam: 0 }),
      one: fr._(id, { all: 5, inTeam: 1 }),
      several: fr._(id, { all: 5, inTeam: 2 }),
    }).toStrictEqual({
      none: "0 sur 5 participe",
      one: "1 sur 5 participe",
      several: "2 sur 5 participent",
    });
  });

  it("uses singular agreement when adding people to one existing person in Spanish and French", () => {
    const id =
      "{count, plural, one {They join the person I already have.} other {They join the # people I already have.}}";
    const rendered = (locale: "es" | "fr", count: number): string => {
      const entry = catalog(locale).find((each) => each.id === id);
      if (entry === undefined) {
        throw new Error(`Missing ${locale} message for ${id}`);
      }
      return setupI18n({
        locale,
        messages: { [locale]: { [id]: entry.str } },
      })._(id, { count });
    };
    expect({
      esOne: rendered("es", 1),
      esMany: rendered("es", 2),
      frOne: rendered("fr", 1),
      frMany: rendered("fr", 2),
    }).toStrictEqual({
      esOne: "Se suman a la persona que ya tengo.",
      esMany: "Se suman a las 2 personas que ya tengo.",
      frOne: "Elles s’ajoutent à la personne que j’ai déjà.",
      frMany: "Elles s’ajoutent aux 2 personnes que j’ai déjà.",
    });
  });

  it("calls nobody du in German, outside the interviews", () => {
    const du = /(?<!\p{L})(?:du|dich|dir|dein(?:e[mnrs]?)?)(?!\p{L})/iu;
    const spoken = (files["./de/messages.po"] ?? "")
      .split(blankLine)
      .filter((block) => {
        const from = [...block.matchAll(/^#: (?<file>.+)$/gmu)].map(
          ({ groups }) => groups?.file ?? ""
        );
        return !from.every((file) =>
          saysDu.some((each) => file.includes(each))
        );
      })
      .map((block) => fieldsOf(block).msgstr ?? "");
    expect(spoken.length).toBeGreaterThan(1000);
    expect(spoken.filter((text) => du.test(text))).toStrictEqual([]);
  });
});
