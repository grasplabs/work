// The code of a connector a client built in Grasp, its ID and title
// placeholders, as global-setup.ts builds it into dist/test/ and
// vite.config.ts aliases it.

declare module "#test-client-connector" {
  const code: string;
  export default code;
}

// One with `probe.*` tools (fixtures/client-probe/connector.ts), built the
// same way.
declare module "#test-client-probe-connector" {
  const code: string;
  export default code;
}

// A draft of one (fixtures/client-draft/connector.ts), built the same way.
declare module "#test-client-draft-connector" {
  const code: string;
  export default code;
}

// A draft whose host is a template (fixtures/client-draft-template), built
// the same way.
declare module "#test-client-template-draft-connector" {
  const code: string;
  export default code;
}
