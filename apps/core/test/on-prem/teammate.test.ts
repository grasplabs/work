import { describe, expect, it } from "vite-plus/test";

import { mockIdp } from "../idp.ts";
import { reviewAssignment } from "../teammate-review.ts";

const idp = mockIdp();

describe("Teammates", () => {
  it("creates and reviews an assignment without a mail connection on-prem", async () => {
    await expect(reviewAssignment(idp)).resolves.toBe("teammate.forbidden");
  });
});
