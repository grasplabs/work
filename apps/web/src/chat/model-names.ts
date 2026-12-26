import { parseCompatibleModelRef } from "@grasp-os/shared/ai-providers";

// How a model is called: by its short name, told apart where two would share
// one.

/**
 * How a model is named wherever the app shows one: the last part of its ID,
 * with GPT in capitals as OpenAI writes it (`gpt-5.5` is GPT-5.5).
 */
export const modelName = (model: string): string => {
  const custom = parseCompatibleModelRef(model);
  const raw =
    custom === undefined
      ? (model.split("/").at(-1) ?? model)
      : custom.modelName;
  return raw.replace(/^gpt(?=-|$)/iu, "GPT");
};

/** A version's parts, as an ID writes them (`5`, `5.5`). */
const versionPart = /^\d+(?:\.\d+)*$/u;

/**
 * A model's short name, as the box shows it in its narrow row: its name
 * without the maker's own prefix, a release date or a tag, each word
 * capitalised and a version's parts joined by dots (`anthropic/claude-opus-5-5`
 * is Opus 5.5, `claude-sonnet-4-5-20250929` Sonnet 4.5); GPT as
 * `modelName` writes it (GPT-5.5).
 */
export const shortModelName = (model: string): string => {
  const name = modelName(model)
    .replace(/[@:].*$/u, "")
    .replace(/-(?:\d{8}|latest)$/u, "");
  if (name.startsWith("GPT")) {
    return name;
  }
  const words: string[] = [];
  for (const word of name.replace(/^claude-(?=.)/iu, "").split(/[-_\s]+/u)) {
    const last = words.at(-1);
    if (
      /^\d{1,2}$/u.test(word) &&
      last !== undefined &&
      versionPart.test(last)
    ) {
      words[words.length - 1] = `${last}.${word}`;
    } else if (/^[a-z]+$/iu.test(word)) {
      words.push(`${word.charAt(0).toUpperCase()}${word.slice(1)}`);
    } else if (word !== "") {
      words.push(word);
    }
  }
  return words.length === 0 ? name : words.join(" ");
};

const customEndpointLabel = (
  model: string,
  endpointLabels?: Readonly<Record<string, string>>
): string | undefined => {
  if (endpointLabels === undefined) {
    return undefined;
  }
  const parsed = parseCompatibleModelRef(model);
  if (
    parsed === undefined ||
    !Object.hasOwn(endpointLabels, parsed.endpointId)
  ) {
    return undefined;
  }
  return endpointLabels[parsed.endpointId];
};

/**
 * `model`'s name among `models`, as the box's picker and its trigger say
 * it: its short name where no other offered model shares it; else its name
 * with its tag kept (`llama:8b` beside `llama:70b`); else with its custom
 * endpoint label (`Llama 3.3 70b · Azure EU`); else its whole ID, so no
 * two of them ever read the same.
 */
export const shownModelName = (
  model: string,
  models: readonly string[],
  endpointLabels?: Readonly<Record<string, string>>
): string => {
  const sharing = (name: (each: string) => string): boolean =>
    models.some((each) => each !== model && name(each) === name(model));
  if (!sharing(shortModelName)) {
    return shortModelName(model);
  }
  if (!sharing(modelName)) {
    return modelName(model);
  }
  const shortWithEndpoint = (each: string): string => {
    const label = customEndpointLabel(each, endpointLabels);
    return label === undefined
      ? shortModelName(each)
      : `${shortModelName(each)} · ${label}`;
  };
  if (!sharing(shortWithEndpoint)) {
    return shortWithEndpoint(model);
  }
  const withEndpoint = (each: string): string => {
    const label = customEndpointLabel(each, endpointLabels);
    return label === undefined
      ? modelName(each)
      : `${modelName(each)} · ${label}`;
  };
  return sharing(withEndpoint) ? model : withEndpoint(model);
};
