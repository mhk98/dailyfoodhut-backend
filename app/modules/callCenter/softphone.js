// SIP settings for the browser softphone of one agent.
//
// The SIP password of an agent is not stored anywhere. It is derived from CALL_SIP_SECRET (from .env)
// and the extension, with HMAC-SHA256. The same derivation is used to write the Asterisk endpoints
// (tools/callcenter-sip-password.js), so the two sides agree without a password table.
const crypto = require("crypto");

const deriveAgentSipPassword = (secret, extension) =>
  crypto.createHmac("sha256", String(secret)).update(`agent:${String(extension)}`).digest("base64url").slice(0, 24);

// What the browser needs to register. Null when the server is not configured for softphones.
const softphoneConfig = ({ extension, secret = process.env.CALL_SIP_SECRET, wsUrl = process.env.CALL_SIP_WSS_URL, domain = process.env.CALL_SIP_DOMAIN }) => {
  if (!secret || !wsUrl || !domain) return null;
  return {
    extension: String(extension),
    password: deriveAgentSipPassword(secret, extension),
    uri: `sip:${extension}@${domain}`,
    wsUrl,
    realm: domain,
  };
};

module.exports = { deriveAgentSipPassword, softphoneConfig };
