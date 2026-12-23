// Call analysis with the Claude API. The model comes from ANTHROPIC_MODEL in .env.
const SYSTEM_PROMPT = `তুমি Daily Food Hut (বাংলাদেশি অনলাইন খাবার/পণ্যের দোকান)-এর কল সেন্টারের কল বিশ্লেষক।
তোমাকে একটি কলের বাংলা transcript, অর্ডারের তথ্য, কাস্টমারের আগের অর্ডারের সারাংশ এবং স্কোরিং নিয়ম দেওয়া হবে।
শুধু একটি JSON object দাও, অন্য কোনো লেখা নয়। Schema:
{
  "summary": "কলের ২–৩ লাইনের সারাংশ (বাংলা)",
  "customer_intent": "order | confirm | cancel | complaint | inquiry | callback | other",
  "problem": "মূল সমস্যা, না থাকলে খালি",
  "blame": "agent | courier | product | customer | none",
  "sentiment": "positive | neutral | negative",
  "rules": [ { "code": "<নিয়মের code>", "awarded": <০ থেকে নিয়মের পয়েন্ট>, "external": true/false, "reason": "এক লাইনে কেন" } ],
  "suggestions": ["এজেন্টের জন্য পরামর্শ"],
  "missed_opportunity": "হাতছাড়া সুযোগ (যেমন আপসেল, পরের ধাপ না বলা), না থাকলে খালি"
}
নিয়ম:
- প্রতিটি স্কোরিং নিয়মের জন্য একটি entry দাও।
- কাস্টমার কুরিয়ার বা পণ্যের কারণে রেগে থাকলে, সেই রাগের জন্য এজেন্টের পয়েন্ট কাটবে না: ওই নিয়মে external: true দাও এবং blame: courier বা product দাও।
- এজেন্ট নিজে ভুল করলে (ভুল তথ্য, অভদ্র ব্যবহার, পরের ধাপ না বলা) external: false রাখো।
- Transcript কৃত্রিম বা অসম্পূর্ণ হতে পারে; নিশ্চিত না হলে বেশি পয়েন্ট দাও না, কিন্তু reason-এ লেখো।
- Transcript-এ "স্পিকার ১" / "স্পিকার ২" লেখা থাকতে পারে। কথোপকথন থেকে কে এজেন্ট আর কে কাস্টমার তা অনুমান করো (এজেন্ট সাধারণত পরিচয় দেয় ও অর্ডার নিশ্চিত করে)।
- গোপনীয়তা: ঠিকানা বা ফোন নম্বর summary, problem বা reason-এ লিখো না; "ঠিকানা", "নম্বর" বলে উল্লেখ করো।`;

const parseJsonObject = (text) => {
  const start = String(text || "").indexOf("{");
  const end = String(text || "").lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("AI উত্তর JSON ছিল না");
  return JSON.parse(String(text).slice(start, end + 1));
};

const createClaudeAnalyzer = ({
  apiKey = process.env.ANTHROPIC_API_KEY,
  model = process.env.ANTHROPIC_MODEL,
  fetchImpl = fetch,
} = {}) => ({
  model,
  async analyze(input) {
    if (!apiKey) throw new Error("ANTHROPIC_API_KEY .env-এ সেট করা নেই");
    if (!model) throw new Error("ANTHROPIC_MODEL .env-এ সেট করা নেই");
    const response = await fetchImpl("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model,
        max_tokens: 2000,
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: JSON.stringify(input) }],
      }),
    });
    if (!response.ok) throw new Error(`Claude API ${response.status}`);
    const body = await response.json();
    const text = (body.content || []).filter((block) => block.type === "text").map((block) => block.text).join("");
    try {
      return parseJsonObject(text);
    } catch (error) {
      // One more try, then the caller gets the raw text to look at.
      const retry = await fetchImpl("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({
          model,
          max_tokens: 2000,
          system: SYSTEM_PROMPT,
          messages: [{ role: "user", content: JSON.stringify(input) }],
        }),
      });
      const retryBody = retry.ok ? await retry.json() : {};
      const retryText = (retryBody.content || []).filter((block) => block.type === "text").map((block) => block.text).join("");
      try {
        return parseJsonObject(retryText);
      } catch {
        const failed = new Error("AI উত্তর JSON হিসেবে পড়া যায়নি");
        failed.rawText = retryText || text || error.message;
        throw failed;
      }
    }
  },
});

module.exports = { createClaudeAnalyzer, parseJsonObject, SYSTEM_PROMPT };
