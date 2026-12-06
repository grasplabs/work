// What the sample-deals app is, apart from its connector: what connect's
// tests in Node read of it, so none of them imports the connector's code.

/** The app's API, which its connector calls and its key is checked at. */
export const sampleDealsHost = "api.sample-deals.test";

/** The header the app takes its key in. */
export const sampleDealsHeader = "x-api-token";
