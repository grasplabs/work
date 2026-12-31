import { i18n } from "@lingui/core";

// Tests read the page's text in English, as written in the code: no
// catalog, so every message is its own source.
i18n.loadAndActivate({ locale: "en", messages: {} });

// React's `act` is how a test draws: without this it warns at each.
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
