// @vitest-environment happy-dom

import { describe, expect, it } from "vite-plus/test";

import { shortModelName, shownModelName } from "./model-names.ts";

describe("a model's short name in the box", () => {
  it("drops the maker's prefix, a date and a tag, capitalises each word and joins a version's parts", () => {
    expect(
      [
        "anthropic/claude-opus-5-5",
        "anthropic/claude-sonnet-4-5-20250929",
        "anthropic/claude-haiku-5-5:thinking",
        "anthropic/claude",
        "openai/gpt-5.5",
        "google/gemini-2.5-flash",
        "mistral/mistral-large-latest",
        "openai/o3-mini",
      ].map(shortModelName)
    ).toStrictEqual([
      "Opus 5.5",
      "Sonnet 4.5",
      "Haiku 5.5",
      "Claude",
      "GPT-5.5",
      "Gemini 2.5 Flash",
      "Mistral Large",
      "o3 Mini",
    ]);
  });

  it("keeps the tag, or the whole ID, where offered models would share a short name, in the picker and on its trigger", () => {
    const offered = [
      "ollama/llama:8b",
      "ollama/llama:70b",
      "openai/gpt-5.5",
      "azure/gpt-5.5",
      "anthropic/claude-opus-5-5",
    ];

    expect(offered.map((each) => shownModelName(each, offered))).toStrictEqual([
      "llama:8b",
      "llama:70b",
      "openai/gpt-5.5",
      "azure/gpt-5.5",
      "Opus 5.5",
    ]);
  });

  it("disambiguates custom endpoints serving the same model name using their label", () => {
    const firstId = "11111111-1111-4111-8111-111111111111";
    const secondId = "22222222-2222-4222-8222-222222222222";
    const first = `openai-compatible/${firstId}/llama-3.3-70b`;
    const second = `openai-compatible/${secondId}/llama-3.3-70b`;
    const offered = [first, second];
    const labels = { [firstId]: "Azure EU", [secondId]: "Local vLLM" };

    expect(
      offered.map((each) => shownModelName(each, offered, labels))
    ).toStrictEqual(["Llama 3.3 70b · Azure EU", "Llama 3.3 70b · Local vLLM"]);
  });
});
