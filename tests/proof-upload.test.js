// Delivery proof photos: the rider upload must land in the private temp folder, never in the public
// UPLOAD_DIR that /images serves. Uses the real multer middleware and a real HTTP request, with both
// folders pointed at a temp directory first, so the project's own folders are not touched.
// This file must not require models.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dfh-proof-'));
process.env.UPLOAD_DIR = path.join(base, 'public');
process.env.PROOF_DIR = path.join(base, 'private');

const { UPLOAD_DIR, PROOF_DIR, PROOF_TMP_DIR } = require('../helpers/fileStorage');
const { uploadProofPhoto } = require('../app/middlewares/upload');

const app = express();
app.post('/up', uploadProofPhoto, (req, res) => res.json({ filename: req.file ? req.file.filename : null }));
app.use((err, req, res, next) => res.status(400).json({ message: err.message }));
const server = app.listen(0, '127.0.0.1');

after(() => {
  server.close();
  fs.rmSync(base, { recursive: true, force: true });
});

const post = (file) => {
  const form = new FormData();
  form.append('image', file.blob, file.name);
  return fetch(`http://127.0.0.1:${server.address().port}/up`, { method: 'POST', body: form });
};

test('the proof temp folder is inside the private proof folder, not the public upload folder', () => {
  assert.ok(PROOF_TMP_DIR.startsWith(PROOF_DIR + path.sep));
  assert.equal(UPLOAD_DIR.startsWith(PROOF_DIR), false);
  assert.ok(fs.existsSync(PROOF_TMP_DIR));
});

test('a rider photo is saved to the private temp folder and not to the public folder', async () => {
  const res = await post({ blob: new Blob([Buffer.from('fake-png-bytes')], { type: 'image/png' }), name: 'door.png' });
  assert.equal(res.status, 200);
  const { filename } = await res.json();
  assert.match(filename, /\.png$/);
  assert.ok(fs.existsSync(path.join(PROOF_TMP_DIR, filename)), 'photo must be in the private temp folder');
  assert.equal(fs.existsSync(path.join(UPLOAD_DIR, filename)), false, 'photo must not be in the public folder');
});

test('a file that is not an allowed image is refused and nothing is written', async () => {
  const before = fs.readdirSync(PROOF_TMP_DIR).length;
  const res = await post({ blob: new Blob(['hello'], { type: 'text/plain' }), name: 'note.txt' });
  assert.equal(res.status, 400);
  assert.equal(fs.readdirSync(PROOF_TMP_DIR).length, before);
});
