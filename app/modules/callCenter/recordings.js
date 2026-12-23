// Call recordings: file names, the folder Asterisk writes to, and safe access.
//
// Asterisk records each bridge under the name callcenter-<callId> (format wav). The file is written
// to CALL_RECORDING_DIR, which must be the same folder Asterisk uses for recordings.
const fs = require("fs");
const path = require("path");

const NAME_PATTERN = /^callcenter-\d+\.wav$/;

const recordingName = (callId) => `callcenter-${Number(callId)}`;
const fileNameFor = (callId) => `${recordingName(callId)}.wav`;

const recordingDir = () => process.env.CALL_RECORDING_DIR || path.join(process.cwd(), "recordings");

// Only names we created: nothing from the request can point outside the folder.
const recordingPath = (fileName) => {
  if (!fileName || !NAME_PATTERN.test(fileName)) return null;
  return path.join(recordingDir(), fileName);
};

const removeRecordingFile = (fileName) => {
  const file = recordingPath(fileName);
  if (!file) return false;
  try {
    fs.unlinkSync(file);
    return true;
  } catch (error) {
    return error.code === "ENOENT"; // already gone counts as removed
  }
};

module.exports = { recordingName, fileNameFor, recordingPath, removeRecordingFile, NAME_PATTERN };
