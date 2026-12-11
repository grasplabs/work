/** `text` without the byte order mark before it, as Rolldown's resolver reads a package.json. */
export const withoutBom = (text: string): string =>
  text.replace(/^\uFEFF/u, "");

/** The JSON `text` holds, a byte order mark before it read past; none if it isn't JSON. */
export const parseJson = (text: string): unknown => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(withoutBom(text));
  } catch {
    // Not JSON: as none.
  }
  return parsed;
};

/** `value[key]` where `value` is an object, else undefined. */
export const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;
