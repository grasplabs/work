// The SDK's connector entries as their modules (build-connectors.ts), which
// the bundler builds connectors with: written into its module by
// build-bundler.ts.

import type { SdkModules } from "./connector.ts";

declare const sdkModules: SdkModules;
export default sdkModules;
