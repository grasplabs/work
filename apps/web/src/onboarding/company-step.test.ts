import { i18n } from "@lingui/core";
import { describe, expect, it } from "vite-plus/test";

import { staffStepReturn } from "./company-step.tsx";

// The staff step always offers a staff list: where the same sign-in again
// may not help, what it says of a sign-in that came back offers it too.
describe("the staff step's word on a sign-in that came back without connecting", () => {
  it("offers the staff list where another way may serve better", () => {
    expect([
      staffStepReturn("connection.provider_refused", i18n),
      staffStepReturn("connection.directory_unreadable", i18n),
      staffStepReturn("connection.org_blocked", i18n),
      staffStepReturn("<b>anything</b>", i18n),
    ]).toStrictEqual([
      "This didn't finish at the service, so nothing changed. Try again. Or use a staff list.",
      "This account can't read your company directory, so nothing changed. Connect it again with an admin account. Or use a staff list.",
      "Your company's settings for this service don't allow Grasp to use it. Connecting again won't fix it. Ask whoever manages it at your company to allow Grasp. Or use a staff list.",
      "The connection didn't finish because of a problem on Grasp's side. Try connecting again. Or use a staff list.",
    ]);
  });

  it("says only why where trying the same again is the way", () => {
    expect([
      staffStepReturn("connection.wrong_account", i18n),
      staffStepReturn("connection.flow_invalid", i18n),
    ]).toStrictEqual([
      "This account isn't from your company. Connect your work account.",
      "This connection attempt can't be finished. Try connecting again.",
    ]);
  });
});
