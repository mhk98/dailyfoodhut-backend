// Bangladesh mobile numbers, in every form the panel and the telephony side may send:
// "01XXXXXXXXX", "+8801XXXXXXXXX", "8801XXXXXXXXX", "1XXXXXXXXX".
// Result is always "8801XXXXXXXXX" (13 digits), or null when the value is not a mobile number.
const normalizeBdPhone = (value) => {
  let digits = String(value || "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("00880")) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith("01")) digits = `880${digits.slice(1)}`;
  else if (digits.length === 10 && digits.startsWith("1")) digits = `880${digits}`;
  return /^8801[3-9]\d{8}$/.test(digits) ? digits : null;
};

// The number the operator dials from a normalized one: +8801XXXXXXXXX.
const toE164 = (normalized) => (normalized ? `+${normalized}` : null);

module.exports = { normalizeBdPhone, toE164 };
