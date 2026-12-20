import { BrainStore } from "../src/store.ts";

export class FleetStore extends BrainStore {
  protected override readonly vocabulary = {
    vessel: {
      attributes: {
        inspection_due: { values: "one" },
        captain_note: { values: "many", ownWordOnly: true },
        carries: { values: "many", relation: ["instrument"] },
      },
    },
  } as const;
}
