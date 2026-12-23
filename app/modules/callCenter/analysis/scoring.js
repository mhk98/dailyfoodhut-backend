// Scoring rules for call analysis. Points of the active rules add up to 100.
const DEFAULT_SCORING_RULES = [
  { code: "greeting_intro", label: "সালাম ও পরিচয়", points: 10, active: true },
  { code: "product_weight", label: "পণ্য ও ওজন মেলানো", points: 20, active: true },
  { code: "address_phone", label: "ঠিকানা ও ফোন মেলানো", points: 20, active: true },
  { code: "price_delivery", label: "দাম ও ডেলিভারি চার্জ বলা", points: 15, active: true },
  { code: "polite", label: "ভদ্র ব্যবহার", points: 20, active: true },
  { code: "next_step", label: "পরের ধাপ বলা", points: 15, active: true },
];

const CODE_PATTERN = /^[a-z0-9_]{2,64}$/;

// Returns { errors } or { rules } with the cleaned list.
const validateScoringRules = (input) => {
  if (!Array.isArray(input) || !input.length) return { errors: ["অন্তত একটি নিয়ম দিন"] };
  const errors = [];
  const seen = new Set();
  const rules = [];
  for (const item of input) {
    const code = String(item?.code || "").trim();
    const label = String(item?.label || "").trim();
    const points = Number(item?.points);
    if (!CODE_PATTERN.test(code)) errors.push(`কোড "${code}" সঠিক নয় (ইংরেজি ছোট হাতের অক্ষর, সংখ্যা, _)`);
    if (seen.has(code)) errors.push(`কোড "${code}" একাধিকবার আছে`);
    seen.add(code);
    if (!label || label.length > 191) errors.push(`নিয়মের নাম খালি বা বড় হয়ে গেছে (${code || "?"})`);
    if (!Number.isInteger(points) || points < 0 || points > 100) errors.push(`${label || code}: পয়েন্ট ০–১০০ হতে হবে`);
    rules.push({ code, label, points, active: item?.active !== false });
  }
  const activeTotal = rules.filter((rule) => rule.active).reduce((sum, rule) => sum + rule.points, 0);
  if (activeTotal !== 100) errors.push(`চালু নিয়মের মোট পয়েন্ট ১০০ হতে হবে (এখন ${activeTotal})`);
  if (errors.length) return { errors };
  return { rules };
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// Score from what the AI said about each rule. The AI gives "awarded" per rule (0..points).
// Guard: when the problem was the courier, the product or nothing at all, a rule the AI marks
// "external" keeps its full points. The agent is not marked down for a courier or product complaint.
const computeScore = (rules, results = [], { blame = "none" } = {}) => {
  const byCode = new Map((Array.isArray(results) ? results : []).map((item) => [String(item?.code), item]));
  const externalAllowed = ["courier", "product", "none"].includes(blame);
  let total = 0;
  let maxTotal = 0;
  const detail = [];
  for (const rule of rules) {
    const item = byCode.get(rule.code);
    let awarded = item ? clamp(Math.round(Number(item.awarded) || 0), 0, rule.points) : 0;
    const external = Boolean(item && item.external === true && externalAllowed);
    if (external) awarded = rule.points;
    total += awarded;
    maxTotal += rule.points;
    detail.push({ code: rule.code, label: rule.label, max: rule.points, awarded, external, reason: item?.reason ? String(item.reason).slice(0, 300) : "" });
  }
  const score = maxTotal ? clamp(Math.round((total / maxTotal) * 100), 0, 100) : 0;
  return { score, detail };
};

module.exports = { DEFAULT_SCORING_RULES, validateScoringRules, computeScore };
