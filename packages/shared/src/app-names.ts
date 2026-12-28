// Whether a name means one of the catalog's apps: by the app's own name,
// or by one of the products it reaches (`CatalogEntry.products`), as a
// person names what they work in. Microsoft 365 is meant by "Outlook" as
// much as by its own name. Only what the entry given says counts: nothing
// here knows a vendor.

/** What an app is known by: its name and the products it reaches. */
export interface NamedApp {
  readonly name: string;
  readonly products?: readonly string[] | undefined;
}

/** Every name `app` is known by. */
const namesOf = ({ name, products = [] }: NamedApp): readonly string[] => [
  name,
  ...products,
];

/**
 * A name as two are compared: one form of each character, lower case,
 * letters and digits only, so "Google Sheets", "google_sheets" and
 * "googlesheets" are one name.
 */
export const plainName = (name: string): string =>
  name
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]/gu, "");

/**
 * Whether `name`, on its own (a tool a document names, an app someone
 * asked for), is `app`: equal to its name or one of its products as
 * `plainName` makes them. A name of no letters or digits is no app.
 */
export const isAppNamed = (app: NamedApp, name: string): boolean => {
  const wanted = plainName(name);
  return (
    wanted !== "" && namesOf(app).some((each) => plainName(each) === wanted)
  );
};

/** A text's own characters, escaped for a pattern. */
const escaped = (text: string): string =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

/**
 * Prose as it is read for names: one form of each character, as
 * `plainName` takes them, and any run of white space one space, so a name
 * wrapped over a line still stands in it.
 */
const spaced = (text: string): string =>
  text.normalize("NFKC").replaceAll(/\s+/gu, " ").trim();

/**
 * Whether `text`, prose, names `app`: its name or one of its products
 * stands in it whole, case aside, never inside a longer word or number. A
 * part of a name is not the app: "google" alone is not Google Workspace,
 * and "ticket" in "tickets" is no system. A name of no letters or digits
 * names nothing.
 */
export const isAppNamedIn = (app: NamedApp, text: string): boolean => {
  const read = spaced(text);
  return namesOf(app).some(
    (name) =>
      plainName(name) !== "" &&
      new RegExp(
        `(?<![\\p{L}\\p{N}])${escaped(spaced(name))}(?![\\p{L}\\p{N}])`,
        "iu"
      ).test(read)
  );
};
