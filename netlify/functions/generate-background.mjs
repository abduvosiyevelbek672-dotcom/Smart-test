// Background function: may run for minutes. Returns 202 at once; the result is saved
// in the "jobs" store and the browser polls GET /api/job/<id>.
import { st, teacherOf, day } from "../lib/common.mjs";

const MODEL = () => process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
const MAX_PER_DAY = () => Number(process.env.MAX_GEN_PER_DAY || 30);

function buildPrompt(count, hasText) {
  return (
    `You are an experienced exam author. Using ONLY the material provided, write exactly ${count} multiple-choice questions in the SAME LANGUAGE as the material. ` +
    `Spread the questions evenly across the whole material and test understanding, not trivia. Each question has exactly 4 options with one correct answer and plausible wrong options. ` +
    `Vary which position is correct. Never use "all of the above" or "none of the above". ` +
    `Reply with only JSON in this shape: {"title":"short topic title","questions":[{"q":"question","options":["a","b","c","d"],"answer":0,"explanation":"one short sentence"}]} ` +
    `where answer is the 0-based index of the correct option.` +
    (hasText ? "" : " The material is in the attached image(s).")
  );
}

function parseJson(text) {
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  if (a < 0 || b < a) throw new Error("no json");
  return JSON.parse(text.slice(a, b + 1));
}

export default async (req) => {
  const jobs = st("jobs");
  const user = teacherOf(req);
  let body;
  try { body = await req.json(); } catch { return; }
  const id = String(body.jobId || "");
  if (!user || !/^[A-Za-z0-9-]{8,64}$/.test(id)) return;
  const fail = (message) => jobs.setJSON(id, { status: "error", owner: user.email, message });

  try {
    await jobs.setJSON(id, { status: "working", owner: user.email });
    const count = [10, 20, 30].includes(body.count) ? body.count : 10;
    const text = typeof body.text === "string" ? body.text.slice(0, 60000) : "";
    const images = Array.isArray(body.images) ? body.images.slice(0, 8) : [];
    if (!text.trim() && !images.length) return fail("empty");
    const useGemini = !!process.env.GEMINI_API_KEY;
    if (!useGemini && !process.env.ANTHROPIC_API_KEY) return fail("no_key");

    // daily cap per teacher so a leaked account cannot burn the API budget
    const users = st("users");
    const rec = await users.get(user.email, { type: "json" });
    if (!rec) return fail("auth");
    const g = rec.gen && rec.gen.day === day() ? rec.gen : { day: day(), n: 0 };
    if (g.n >= MAX_PER_DAY()) return fail("limit");
    rec.gen = { day: g.day, n: g.n + 1 };
    await users.setJSON(user.email, rec);

    const promptText = buildPrompt(count, !!text.trim()) + (text.trim() ? "\n\n=== MATERIAL ===\n" + text : "");
    const imgs = [];
    for (const img of images) {
      const m = /^data:(image\/(?:jpeg|png|webp|gif));base64,(.+)$/.exec(String(img));
      if (m) imgs.push({ mime: m[1], data: m[2] });
    }

    let raw;
    if (useGemini) {
      const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
      const parts = imgs.map((i) => ({ inline_data: { mime_type: i.mime, data: i.data } }));
      parts.push({ text: promptText });
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": process.env.GEMINI_API_KEY, "content-type": "application/json" },
        body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseMimeType: "application/json", maxOutputTokens: 16000 } }),
      });
      if (!r.ok) return fail("api_" + r.status);
      const data = await r.json();
      raw = ((data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || []).map((p) => p.text || "").join("");
    } else {
      const content = imgs.map((i) => ({ type: "image", source: { type: "base64", media_type: i.mime, data: i.data } }));
      content.push({ type: "text", text: promptText });
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: MODEL(), max_tokens: 12000, messages: [{ role: "user", content }] }),
      });
      if (!r.ok) return fail("api_" + r.status);
      const data = await r.json();
      raw = (data.content || []).map((c) => c.text || "").join("");
    }
    const out = parseJson(raw);
    const questions = (out.questions || [])
      .filter((q) => q && typeof q.q === "string" && Array.isArray(q.options) && q.options.length === 4 && Number.isInteger(q.answer) && q.answer >= 0 && q.answer < 4)
      .slice(0, count)
      .map((q) => ({ q: String(q.q), options: q.options.map(String), answer: q.answer, explanation: String(q.explanation || "") }));
    if (!questions.length) return fail("empty_result");
    await jobs.setJSON(id, { status: "done", owner: user.email, result: { title: String(out.title || "").slice(0, 80), questions } });
  } catch (e) {
    await fail("error");
  }
};
