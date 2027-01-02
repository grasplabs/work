// Which language a document is written in, where whoever wrote it didn't say:
// its file says so for Word's spelling check, and a page breaks its words by
// it. Told by the small words every text in a language is full of.

const common: Readonly<Record<string, ReadonlySet<string>>> = {
  de: new Set(
    "der die das und ist nicht ein eine zu den dem mit für auf wir sie von auch werden wird oder im".split(
      " "
    )
  ),
  en: new Set(
    "the and is are to of in it that you we for with on be this not or at as".split(
      " "
    )
  ),
  es: new Set(
    "el la los las y es de que en un una no para con por se del al lo más".split(
      " "
    )
  ),
  fr: new Set(
    "le la les et est des un une pas pour dans du que qui nous vous avec sur au ce".split(
      " "
    )
  ),
  nl: new Set(
    "de het een en is van niet dat op voor met zijn we je te aan wordt ook of er".split(
      " "
    )
  ),
};

/** As much of a text as says enough. */
const read = 4000;
/** The least small words that tell. */
const least = 3;

/** The language `text` is written in, of those Grasp speaks; `otherwise` where it is another, or can't be told. */
export const writtenLanguage = (text: string, otherwise: string): string => {
  const words =
    text
      .slice(0, read)
      .toLowerCase()
      .match(/\p{L}+/gu) ?? [];
  const [first, second] = Object.entries(common)
    .map(([language, small]) => ({
      language,
      count: words.filter((word) => small.has(word)).length,
    }))
    .toSorted((one, other) => other.count - one.count);
  return first !== undefined &&
    first.count >= least &&
    first.count > (second?.count ?? 0)
    ? first.language
    : otherwise;
};
