import { describe, expect, it } from "vite-plus/test";

import { errorFields } from "../src/log.ts";

describe("what is logged of an error", () => {
  it("leaves out every value a failed database statement carried, also one that looks like a stack's line", () => {
    const values = "ben@acme.test,Dear Ben,\n    at the office\nparams: secret";
    const error = new Error(
      `Failed query: insert into "mail" values (?, ?)\nparams: ${values}`,
      { cause: new Error("D1_ERROR: database is locked") }
    );
    const fields = errorFields(error);

    expect(fields).toMatchObject({
      errorName: "Error",
      errorMessage:
        'Failed query: insert into "mail" values (?, ?): D1_ERROR: database is locked',
    });
    expect(fields.errorStack).toMatch(/\n\s+at .*log\.test\.ts/u);
    expect(JSON.stringify(fields)).not.toMatch(/Ben|acme|office|secret/iu);
  });

  it("leaves any other error as it was thrown", () => {
    const error = new TypeError("Not a list");

    expect(errorFields(error)).toStrictEqual({
      errorName: "TypeError",
      errorMessage: "Not a list",
      errorStack: error.stack,
    });
  });
});
