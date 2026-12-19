const fs = require("fs");
const path = require("path");

// Uploaded images/PDFs are stored on disk and served from /images.
// In production point UPLOAD_DIR outside the deployed app folder, or files
// are lost on the next deploy.
// Relative values resolve from the project root (next to server.js), not cwd.
const UPLOAD_DIR = path.resolve(__dirname, "..", process.env.UPLOAD_DIR || "images");

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// Delivery photos: private, never served by /images. Uploads land in PROOF_TMP_DIR first and are
// moved to PROOF_DIR once the attempt is saved. Both folders live inside PROOF_DIR, so nothing
// private is ever written to the public UPLOAD_DIR.
const PROOF_DIR = path.resolve(__dirname, "..", process.env.PROOF_DIR || "private/proofs");
const PROOF_TMP_DIR = path.join(PROOF_DIR, "tmp");
fs.mkdirSync(PROOF_TMP_DIR, { recursive: true });

// Writes `buffer` as UPLOAD_DIR/<name> and returns the stored name.
const saveFile = async (buffer, name) => {
  await fs.promises.writeFile(path.join(UPLOAD_DIR, name), buffer);
  return name;
};

module.exports = {
  UPLOAD_DIR,
  PROOF_DIR,
  PROOF_TMP_DIR,
  saveFile,
};
