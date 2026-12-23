// Prints the SIP password of each agent extension, derived from CALL_SIP_SECRET (.env).
// Use the output in the Asterisk pjsip.conf auth section of each agent endpoint.
// Nothing is written to disk and no password is stored in the database.
//
//   node tools/callcenter-sip-password.js 1001 1002
//
// Keep the output private: it is a credential.

try {
  require("dotenv").config();
} catch {
  // dotenv is optional here; the variable may already be set in the environment.
}
const { deriveAgentSipPassword } = require("../app/modules/callCenter/softphone");

const secret = process.env.CALL_SIP_SECRET;
const extensions = process.argv.slice(2).filter((value) => /^\d{3,6}$/.test(value));

if (!secret) {
  console.error("CALL_SIP_SECRET is not set in .env");
  process.exit(1);
}
if (!extensions.length) {
  console.error("usage: node tools/callcenter-sip-password.js <extension> [extension...]");
  process.exit(1);
}
for (const extension of extensions) {
  console.log(`${extension} ${deriveAgentSipPassword(secret, extension)}`);
}
