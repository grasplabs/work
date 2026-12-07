import { readFileSync } from "node:fs";
import path from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";

import { defineConfig, devices } from "@playwright/test";
import type { Project } from "@playwright/test";
import { z } from "zod";

import {
  localAppsOrigin,
  localSignIn,
} from "./apps/core/test/sign-in-config.ts";
import {
  testAdminCallSecret,
  testAuthSecret,
  testCapabilityKey,
  testErasureKey,
  testTokenKey,
} from "./e2e/people.ts";
import {
  coreInspectorPort,
  corePort,
  connectConfig,
  coreConfig,
  coreRouterSecret,
  idpInspectorPort,
  idpOrigin,
  idpPort,
  makeOriginCertificate,
  migratedStateDir,
  modelFakePort,
  origin,
  originCertificate,
  routedCorePort,
  stateDir,
  workersPerStack,
} from "./e2e/stack.ts";

/**
 * What the browser's own sandbox and policy hold, run in every browser
 * engine: a page's attacks on its frame, and how browsers keep an App's
 * own address apart from Grasp's and every other App's.
 */
const browserPolicyTests =
  /(?:page-attacks|card-pictures|app-address)\.e2e\.ts$/u;
// The origin's certificate (e2e/stack.ts): made as the run starts, in
// Playwright's own process, which loads this file first and passes it on
// to every process it starts, the stack's servers and its workers among
// them. Node trusts it in each, where the setup and the tests call the
// stack, as a browser trusts a client's.
makeOriginCertificate();
setDefaultCACertificates([
  ...getCACertificates("default"),
  originCertificate().cert,
]);

/**
 * The Brain found by meaning (e2e/brain-meaning.e2e.ts): its stack runs the
 * model core ships, whose first loads (the question embedder, then each
 * bulk embedder, copying the 99 MB token table) take the stack's one
 * workerd thread for long stretches. Beside other tests, and the setup's
 * platform warm-up, that failed them (November 2026), so it runs in a
 * project of its own, on a stack of its own in CI, the only one with the
 * model (.github/workflows/ci.yml).
 */
export const brainMeaningTests = /brain-meaning\.e2e\.ts$/u;
/**
 * An App built with the npm packages its builder approved
 * (e2e/chart-packages.e2e.ts): sealing its draft bundles the packages, and
 * took 8.4 s of the stack's one workerd thread at once in CI, where any
 * other App build's step took at most 0.35 s (December 2026). The local
 * stack runs every Worker on that one thread, so for those seconds core
 * answered nothing else, not even the rest of an answer it had begun: an
 * App's page beside it, which has 10 s to load its modules
 * (`pageLimits.stageMs`), didn't start, and its test failed. So it runs in
 * a project of its own, one test at a time, with no other test beside it.
 * That hides a real fault rather than mending it: on a runtime with one
 * thread, as on-prem's plain workerd, a build with packages freezes
 * everyone else's requests for as long. It only keeps that fault from
 * failing other tests.
 */
export const packageBuildTests = /chart-packages\.e2e\.ts$/u;
/**
 * Grasp's go (e2e/onboarding.e2e.ts): taking it back closes the deployment,
 * which signs out everyone the other tests signed in. So it runs last, in
 * a project of its own after all the others, one test at a time.
 */
export const onboardingTests = /onboarding\.e2e\.ts$/u;
/**
 * A company's own onboarding flow, and Grasp's go as its admin waits for
 * it (e2e/onboarding-flow.e2e.ts): each closes the deployment, changes
 * its flow or replaces its roster, which signs out, turns away or changes
 * what everyone else on the stack sees, so they run in a project of their
 * own, one test at a time. They run before Grasp's go's other tests, as
 * they turn the interviews off, which holds only while nobody on the team
 * is told yet.
 */
export const onboardingFlowTests = /onboarding-flow\.e2e\.ts$/u;
/**
 * Someone's own interview (e2e/interview.e2e.ts): its link goes out once
 * the agreements are in, which tells the team, and the onboarding's tests
 * expect links that wait. So it runs after them, one test at a time.
 */
export const interviewTests = /interview\.e2e\.ts$/u;
/**
 * The journeys that matter most, end to end (e2e/*-journey.e2e.ts): the
 * admin's onboarding, an employee's interview on a phone, a lead's about
 * their team. Each sends links, which tells the team, and replaces the roster
 * the tests before read, so they run last, one at a time.
 */
export const journeyTests = /journey\.e2e\.ts$/u;
/**
 * The admin's journeys (e2e/admin): they run on a stack of their
 * own (playwright.admin.config.ts).
 */
const adminTests = /\/e2e\/admin\//u;
const ci = process.env.CI === "true";
/**
 * Whether the stack's code and its migrated empty state are built already
 * (`GRASP_E2E_PREBUILT=true`): CI builds them once, in a job of its own,
 * for every part's stack (`vp run e2e:build`, e2e/build.ts): the release
 * as main builds it, whose static files and core's bundle the stack runs.
 * A part only starts it. Locally it builds each time, as the checkout
 * changes between runs, with `vp run dev`, from core's source.
 */
const prebuilt = process.env.GRASP_E2E_PREBUILT === "true";

/**
 * Core's `dev:start` (apps/core/package.json), which starts core and
 * connect on wrangler dev: run as it is, from core's folder, with the
 * workspace's binaries on the path, not through `vp run --filter`, which
 * took 3 s of each CI part's start to find it (November 2026).
 */
const coreDevStart = z
  .object({ scripts: z.object({ "dev:start": z.string() }) })
  .parse(
    JSON.parse(
      readFileSync(
        path.join(import.meta.dirname, "apps/core/package.json"),
        "utf-8"
      )
    )
  ).scripts["dev:start"];

/** The workspace's binaries, core's first, as its scripts find them. */
const binaries = [
  path.join(import.meta.dirname, "apps/core/node_modules/.bin"),
  path.join(import.meta.dirname, "node_modules/.bin"),
].join(path.delimiter);

/**
 * Wrangler's own log of core's dev server, every line of it, in
 * Playwright's output folder: emptied as a run starts, before the servers
 * do, and kept with the traces.
 */
const coreLog = path.join(import.meta.dirname, "test-results/core-dev.log");

/**
 * Wrangler's own log of the fake IdP's dev server, beside core's: its
 * start, any reload, and a line for each request it answered, with the
 * time (apps/core/test/idp-worker.ts). A sign-in whose fetch of the IdP's
 * keys timed out in a run's global setup (December 2026) left no trace of
 * the IdP's side.
 */
const idpLog = path.join(import.meta.dirname, "test-results/idp-dev.log");

/** A `--var` for wrangler dev, quoted once for the shell. */
const devVar = (name: string, value: string): string =>
  `--var '${name}:${value}'`;

/**
 * The projects that run side by side, from the start: the product's tests
 * in Chromium, and the browser policy tests in each engine.
 */
const parallelProjects: Project[] = [
  {
    name: "chromium",
    use: { ...devices["Desktop Chrome"] },
    testIgnore: [
      brainMeaningTests,
      packageBuildTests,
      onboardingFlowTests,
      onboardingTests,
      interviewTests,
      journeyTests,
      adminTests,
    ],
  },
  // A page's frame and the product page are held by the browser's own
  // sandbox and policy, so what they can't do is shown in each engine:
  // only those files, as the rest tests the product, not the browser.
  {
    name: "firefox",
    use: { ...devices["Desktop Firefox"] },
    testMatch: browserPolicyTests,
  },
  {
    name: "webkit",
    use: { ...devices["Desktop Safari"] },
    testMatch: browserPolicyTests,
  },
];

/**
 * The projects that run one after another, in this order, on the same
 * stack: an App built with packages and the Brain found by meaning, each
 * alone, then a company's own flow, Grasp's go, the interviews and the
 * journeys, each changing what every test after it sees.
 */
const serialProjects: Project[] = [
  {
    name: "package-builds",
    use: { ...devices["Desktop Chrome"] },
    testMatch: packageBuildTests,
    workers: 1,
  },
  {
    name: "brain-meaning",
    use: { ...devices["Desktop Chrome"], trace: "retain-on-failure" },
    testMatch: brainMeaningTests,
    workers: 1,
  },
  {
    name: "onboarding-flow",
    use: { ...devices["Desktop Chrome"], trace: "retain-on-failure" },
    testMatch: onboardingFlowTests,
    workers: 1,
  },
  {
    name: "onboarding",
    // Never tried again (below), so a trace is kept of the run that failed.
    use: { ...devices["Desktop Chrome"], trace: "retain-on-failure" },
    testMatch: onboardingTests,
    workers: 1,
    // Not tried again: once a link is out the team is told, and nothing
    // undoes that (the agreements stay as they were), so a second try
    // would only fail on what the first one did. A failure shows as itself.
    retries: 0,
  },
  {
    name: "interview",
    use: { ...devices["Desktop Chrome"], trace: "retain-on-failure" },
    testMatch: interviewTests,
    workers: 1,
  },
  {
    name: "journeys",
    // Never tried again: a flaky journey shows as itself, with the trace
    // of the run that failed.
    use: { ...devices["Desktop Chrome"], trace: "retain-on-failure" },
    testMatch: journeyTests,
    workers: 1,
    retries: 0,
  },
];

/**
 * The serial projects CI runs each on a stack of its own, each about a
 * minute of tests: the Brain found by meaning, the only stack with the
 * model, the interviews, and the three journeys in turn. The others,
 * about 55 s of tests together, share one stack (`serial`). On a stack
 * each (the journeys a file a stack), each of six cost a runner and about
 * 45 s of setting it up and starting its stack for 10 to 30 s of tests;
 * all six on one stack would make it the run's last e2e part (December
 * 2026).
 */
const ownStack = new Set(["brain-meaning", "interview", "journeys"]);

/** `projects` one after another, the first after `before`. */
const inTurn = (projects: readonly Project[], before: string[]): Project[] =>
  projects.map((project, index) => ({
    ...project,
    dependencies: index === 0 ? before : [projects[index - 1]?.name ?? ""],
  }));

/**
 * Which part of the suite runs (`GRASP_E2E_PART`): all of it, on one
 * stack, unless CI splits it. Playwright runs a project's dependencies in
 * full on every shard, so `--shard` alone can't split a suite whose
 * serial tail depends on everything before it. CI runs the parallel part
 * in parts (`parallel`, with a test list of each, scripts/e2e-parts.ts:
 * Chromium's tests in five, Firefox's and WebKit's a part each), each of
 * `brain-meaning`, `interview` and `journeys` on a stack of its own, and
 * the other serial projects in turn on one more (`serial`): they run one
 * after another locally only so that what one does can't change what the
 * next sees, or so that nothing runs beside them, and a stack of its own
 * sees nothing before it. Locally all of it runs on one stack, the serial
 * projects last.
 */
const e2eProjects = (): Project[] => {
  const part = process.env.GRASP_E2E_PART;
  if (part === undefined || part === "") {
    return [
      ...parallelProjects,
      ...inTurn(
        serialProjects,
        parallelProjects.map(({ name }) => name ?? "")
      ),
    ];
  }
  if (part === "parallel") {
    return parallelProjects;
  }
  if (part === "serial") {
    return inTurn(
      serialProjects.filter(({ name }) => !ownStack.has(name ?? "")),
      []
    );
  }
  const alone = serialProjects.find(({ name }) => name === part);
  if (alone !== undefined && ownStack.has(part)) {
    return [alone];
  }
  throw new Error(
    `GRASP_E2E_PART is "${part}": leave it unset, or set "parallel", "serial", "brain-meaning", "interview" or "journeys".`
  );
};

export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.e2e.ts",
  // Twice the longest test, so a test that hangs fails and is tried again
  // soon. In 40 merge queue runs (November 2026, about 4,600 tests run)
  // none passed after more than 46 s, the onboarding's longest; a hang
  // spent the 180 s this was before every retry. A test that waits longer
  // on purpose says so (`test.setTimeout`), and a file's sign-ins have
  // their own time (e2e/contexts.ts).
  timeout: 100_000,
  forbidOnly: ci,
  retries: ci ? 2 : 0,
  workers: workersPerStack,
  globalSetup: "./e2e/setup.ts",
  reporter: ci ? "github" : "list",
  use: {
    baseURL: origin,
    // The origin's certificate is the run's own, self-signed
    // (e2e/stack.ts).
    ignoreHTTPSErrors: true,
    trace: "on-first-retry",
  },
  projects: e2eProjects(),
  // Never a server already running: on this checkout's ports (e2e/stack.ts)
  // that is a stale run or another checkout's stack, with state the tests
  // don't expect. Playwright then fails, naming the port.
  webServer: [
    // The full local stack: core serves the built frontend, as in
    // production. `--local` keeps remote bindings off, so it runs without
    // Cloudflare credentials. It starts from empty state, as in CI, kept
    // apart from `vp run dev`'s. This can't wait for the global setup,
    // which Playwright runs once the servers are up. People sign in through
    // the fake IdP below (e2e/people.ts).
    {
      command: [
        // Connect's config, which sends the AI providers' requests to the
        // fake ones below (e2e/connect-config.ts).
        "node e2e/connect-config.ts &&",
        // Prebuilt, the state is a copy of the migrated empty one
        // e2e/build.ts made. The dirs come from `env` below, so no path is
        // ever shell syntax.
        ...(prebuilt
          ? [
              'rm -rf "$DEV_PERSIST_TO" &&',
              'cp -R "$E2E_MIGRATED_STATE" "$DEV_PERSIST_TO" &&',
              // The model core ships, when this machine holds its files: in
              // CI only the brain-meaning part's does
              // (.github/workflows/ci.yml), so no other stack loads it.
              'node scripts/local-model-files.ts --persist-to "$DEV_PERSIST_TO" -c apps/core/wrangler.jsonc &&',
              "cd apps/core &&",
              coreDevStart,
            ]
          : [
              'rm -rf "$DEV_PERSIST_TO" &&',
              "vp run --filter @grasp-os/core dev",
            ]),
        `--local --port ${routedCorePort} --inspector-port ${coreInspectorPort}`,
        // Over HTTPS, with the origin's certificate (e2e/stack.ts), from
        // the environment, so no path is shell syntax: wrangler dev
        // rewrites the headers that name the address it was asked at to
        // the one it passes on, scheme and all, so it is asked at the
        // origin's own, as the router's stand-in does
        // (e2e/router-stand-in.ts). Connect's config says so too
        // (e2e/connect-config.ts): these reach core's config alone.
        '--local-protocol https --https-key-path "$E2E_CERTIFICATE_DIR/key.pem" --https-cert-path "$E2E_CERTIFICATE_DIR/cert.pem"',
        // Core as a release builds it, from its source too: none of the
        // local stack's shortcuts behind `import.meta.env.DEV`
        // (apps/core/src/env.d.ts), which the release's bundle doesn't
        // hold, so a journey that passes here passes in CI.
        "--define 'import.meta.env.DEV:false'",
        // Reached through the router's stand-in below, as a release is
        // through the router: a release lets no request in without it.
        devVar("ROUTER_SECRET", coreRouterSecret),
        devVar("BETTER_AUTH_SECRET", testAuthSecret),
        devVar("ADMIN_CALL_SECRET", testAdminCallSecret),
        devVar("ERASURE_KEY", testErasureKey),
        ...Object.entries(localSignIn(origin, idpOrigin)).map(([name, value]) =>
          devVar(
            name,
            typeof value === "string" ? value : JSON.stringify(value)
          )
        ),
        // Each App's address: its own origin below `localhost`, which the
        // router's stand-in answers as it does the origin, at its port.
        devVar("APPS_ORIGIN", localAppsOrigin(origin)),
        // A run waits on its person (a held change, or a call whose answer
        // was lost) checking every 2 s at first, not every minute, so a
        // test sees it go on once they decided.
        devVar("WORKFLOW_OFF_WAIT_MS", "2000"),
        // Who core's mail is from (src/mail.ts), as a deployment sets it:
        // the onboarding names its domain for the admin to let through.
        devVar(
          "MAIL_FROM",
          JSON.stringify({
            name: "Stephen at Grasp",
            address: "onboarding@mail.localhost",
          })
        ),
      ].join(" "),
      env: {
        PATH: `${binaries}${path.delimiter}${process.env.PATH ?? ""}`,
        DEV_PERSIST_TO: stateDir,
        E2E_MIGRATED_STATE: migratedStateDir,
        // Core's dev script runs connect with it (e2e/connect-config.ts).
        CONNECT_WRANGLER_CONFIG: connectConfig,
        // Prebuilt, core is the release's bundle as it ships, run without
        // bundling (e2e/build.ts); otherwise its source, as `vp run dev`
        // bundles it.
        ...(prebuilt ? { CORE_WRANGLER_CONFIG: coreConfig } : {}),
        // Core signs each connector call's capability and connect checks
        // it: from the environment, which wrangler gives both Workers, as
        // a `--var` reaches core alone.
        CAPABILITY_SIGNING_KEY: testCapabilityKey,
        // Connect seals the AI provider keys the stack connects with it.
        TOKEN_ENCRYPTION_KEY: testTokenKey,
        // Warnings and errors on the console (`stdout`, above); every line,
        // at every level, the runtime's own among them, in wrangler's log,
        // kept with the run's traces (CI uploads `test-results/`).
        WRANGLER_LOG: "warn",
        WRANGLER_LOG_PATH: coreLog,
      },
      port: routedCorePort,
      reuseExistingServer: false,
      // Its output too, not only its errors: miniflare says on stdout, as a
      // warning, when the Workers runtime crashed and is being restarted,
      // which is what a dropped request in a job's log most likely was
      // (November 2026). The console shows warnings and errors only
      // (`WRANGLER_LOG`, below): at info, a line for each request and
      // core's info events added about 36,000 lines a minute.
      stdout: "pipe",
      // Building the frontend and starting wrangler takes about 120 s on a
      // CI runner, so a runner a few seconds slower missed a 120 s limit
      // before any test ran.
      timeout: 240_000,
    },
    // Stands in for the router: the stack's origin, which adds the router
    // secret to every request to core (e2e/router-stand-in.ts).
    {
      command: "node e2e/router-stand-in.ts",
      port: corePort,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    // Stands in for the AI providers: connect sends every model request
    // here, so none leaves the machine (e2e/model-fake.ts).
    {
      command: "node e2e/model-fake.ts",
      port: modelFakePort,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    // Stands in for the client's Entra tenant.
    {
      command: `node_modules/.bin/wrangler dev -c apps/core/test/idp.wrangler.jsonc --port ${idpPort} --inspector-port ${idpInspectorPort}`,
      env: { WRANGLER_LOG_PATH: idpLog },
      port: idpPort,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
