// Bangla voice prompt for Auto Call, built from short clips (one wav per clip).
//
// Prompt: "আসসালামু আলাইকুম, ডেইলি ফুড হাট থেকে বলছি। আপনার অর্ডার নম্বর [ID], মোট [টাকা] টাকা।
//          কনফার্ম করতে ১, বাতিল করতে ২, আমাদের প্রতিনিধির সঙ্গে কথা বলতে ৩ চাপুন।"
// The order number is read digit by digit. The amount is joined from number clips (0–99) and the
// units কোটি / লাখ / হাজার / শত. Clip files are made by tools/generate-autocall-audio.js.
const path = require("path");

const NUMBER_WORDS = [
  "শূন্য", "এক", "দুই", "তিন", "চার", "পাঁচ", "ছয়", "সাত", "আট", "নয়",
  "দশ", "এগারো", "বারো", "তেরো", "চৌদ্দ", "পনেরো", "ষোল", "সতেরো", "আঠারো", "উনিশ",
  "বিশ", "একুশ", "বাইশ", "তেইশ", "চব্বিশ", "পঁচিশ", "ছাব্বিশ", "সাতাশ", "আটাশ", "উনত্রিশ",
  "ত্রিশ", "একত্রিশ", "বত্রিশ", "তেত্রিশ", "চৌত্রিশ", "পঁয়ত্রিশ", "ছত্রিশ", "সাইত্রিশ", "আটত্রিশ", "উনচল্লিশ",
  "চল্লিশ", "একচল্লিশ", "বিয়াল্লিশ", "তেতাল্লিশ", "চুয়াল্লিশ", "পঁয়তাল্লিশ", "ছেচল্লিশ", "সাতচল্লিশ", "আটচল্লিশ", "উনপঞ্চাশ",
  "পঞ্চাশ", "একান্ন", "বায়ান্ন", "তিপ্পান্ন", "চুয়ান্ন", "পঞ্চান্ন", "ছাপ্পান্ন", "সাতান্ন", "আটান্ন", "উনষাট",
  "ষাট", "একষট্টি", "বাষট্টি", "তেষট্টি", "চৌষট্টি", "পঁয়ষট্টি", "ছেষট্টি", "সাতষট্টি", "আটষট্টি", "উনসত্তর",
  "সত্তর", "একাত্তর", "বাহাত্তর", "তিয়াত্তর", "চুয়াত্তর", "পঁচাত্তর", "ছিয়াত্তর", "সাতাত্তর", "আটাত্তর", "উনআশি",
  "আশি", "একাশি", "বিরাশি", "তিরাশি", "চুরাশি", "পঁচাশি", "ছিয়াশি", "সাতাশি", "আটাশি", "উননব্বই",
  "নব্বই", "একানব্বই", "বিরানব্বই", "তিরানব্বই", "চুরানব্বই", "পঁচানব্বই", "ছিয়ানব্বই", "সাতানব্বই", "আটানব্বই", "নিরানব্বই",
];

const UNITS = { hundred: "শত", thousand: "হাজার", lakh: "লাখ", crore: "কোটি" };

// Every clip the prompt can use: key -> text to speak. The generator script reads this.
const CLIP_TEXT = {
  intro: "আসসালামু আলাইকুম, ডেইলি ফুড হাট থেকে বলছি। আপনার অর্ডার নম্বর",
  total: "মোট",
  outro: "টাকা। কনফার্ম করতে ১, বাতিল করতে ২, আমাদের প্রতিনিধির সঙ্গে কথা বলতে ৩ চাপুন।",
  // Played before a call goes on, when the settings say so (analysis.notice).
  notice: "এই কলটি মান উন্নয়নের জন্য রেকর্ড করা হতে পারে।",
  ...Object.fromEntries(NUMBER_WORDS.map((word, n) => [`n-${n}`, word])),
  ...Object.fromEntries(Object.entries(UNITS).map(([key, word]) => [key, word])),
};

// Clip keys that say a whole number (0 .. 999,99,99,999 etc.).
const numberClips = (value) => {
  let n = Math.max(0, Math.round(Number(value) || 0));
  if (n === 0) return ["n-0"];
  const out = [];
  const crore = Math.floor(n / 10000000);
  n %= 10000000;
  const lakh = Math.floor(n / 100000);
  n %= 100000;
  const thousand = Math.floor(n / 1000);
  n %= 1000;
  const hundred = Math.floor(n / 100);
  n %= 100;
  if (crore) out.push(...numberClips(crore), "crore");
  if (lakh) out.push(...numberClips(lakh), "lakh");
  if (thousand) out.push(...numberClips(thousand), "thousand");
  if (hundred) out.push(`n-${hundred}`, "hundred");
  if (n) out.push(`n-${n}`);
  return out;
};

// Keys in order for one call. invoiceId: the customer's order number (digits are read one by one).
const buildPromptKeys = ({ invoiceId, orderId, total }) => {
  const digits = String(invoiceId || orderId || "").replace(/\D/g, "");
  const orderDigits = [...digits].map((d) => `n-${Number(d)}`);
  return ["intro", ...orderDigits, "total", ...numberClips(total), "outro"];
};

// The URI Asterisk plays for a clip (no extension). soundDir: the folder that holds autocall/<key>.wav.
const soundUri = (key, soundDir) => `sound:${path.join(soundDir, "autocall", key).replace(/\\/g, "/")}`;

module.exports = { NUMBER_WORDS, CLIP_TEXT, numberClips, buildPromptKeys, soundUri };
