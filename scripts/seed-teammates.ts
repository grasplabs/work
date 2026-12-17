import { companyName } from "./seed/company.ts";
import { sessionOf } from "./seed/local.ts";

const sponsor = await sessionOf("admin@acme.test");
try {
  const { organization } = sponsor.api;
  const { name } = await organization.get();
  if (name !== companyName) {
    await organization.update({ name: companyName });
  }
  console.log(
    "Open http://localhost:5173/teammates as admin@acme.test to hire Nova."
  );
} finally {
  sponsor.close();
}
