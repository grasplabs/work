import { describe, expect, it } from "vite-plus/test";

import { isRudeName, nameTrouble } from "../src/soul-names.ts";
import { teammateInputs } from "../src/teammates.ts";

describe("what a Soul can be called", () => {
  it.each([
    ["Mila"],
    ["Dick"],
    ["Fanny"],
    ["Joke"],
    ["Floor"],
    ["Con"],
    ["Randy"],
    ["Lul"],
    ["Bo"],
    ["Ng"],
    ["Zoë"],
    ["Ångström"],
    ["R2-D2"],
    ["J.P."],
    ["Kuttner"],
    ["Hoermann"],
    ["Nazim"],
    ["Louvain"],
    ["Penistone"],
    ["Maria del Carmen van Dijk"],
    ["小林"],
    ["Наталья"],
    ["HR"],
  ])("lets %s be a name", (name) => {
    expect(nameTrouble(name)).toBeUndefined();
  });

  it.each([
    ["Bitch"],
    ["bitch 2"],
    ["B1tch"],
    ["b i t c h"],
    ["Biiitch"],
    ["f.u.c.k"],
    ["Superbitch"],
    ["Klootzak"],
    ["Kut"],
    ["Scheiße"],
    ["Enculé"],
    ["Cabrón"],
  ])("finds %s rude", (name) => {
    expect(isRudeName(name)).toBeTruthy();
    expect(nameTrouble(name)).toBe("rude");
  });

  it.each([
    ["42", "nonsense"],
    ["😀", "nonsense"],
    ["asdf", "nonsense"],
    ["Qwerty", "nonsense"],
    ["aaaa", "nonsense"],
    ["sdkfjh", "nonsense"],
    ["I want help with all my mail", "sentence"],
    ["What do you think?", "sentence"],
  ])("takes %s for no name", (name, trouble) => {
    expect(nameTrouble(name)).toBe(trouble);
  });

  it("is what core takes, for a new Soul and for a new name", () => {
    const profile = {
      role: "Answers",
      hue: "leaf",
      shape: "oval",
      variant: null,
      outsideMail: "review",
    };
    const renamed = (name: string) =>
      teammateInputs.update.safeParse({
        teammateId: "tm_0b5d2bd2-7b07-402d-8000-000000000001",
        generation: 1,
        profile: { ...profile, name },
      }).success;
    const made = (name: string) =>
      teammateInputs.create.safeParse({
        ...profile,
        name,
        starter: "answers",
        playbook: "Answer directly.",
        key: "0b5d2bd2-7b07-402d-8000-000000000002",
      }).success;
    expect([renamed("Mila"), made("Mila")]).toStrictEqual([true, true]);
    expect([renamed("Bitch"), made("Bitch")]).toStrictEqual([false, false]);
  });
});
