import crypto from "node:crypto";
import { st, json, sign, teacherOf, hashPassword, checkPassword, nameKey } from "../lib/common.mjs";

export const config = { path: "/api/*" };

const MAX_EXITS = 3;
const GRACE_MS = 5000;
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newCode = () => Array.from(crypto.randomBytes(6), (x) => CODE_CHARS[x % CODE_CHARS.length]).join("");

const pub = (t) => ({
  code: t.code,
  title: t.title,
  count: t.questions.length,
  minutes: t.minutes,
  questions: t.questions.map((q) => ({ q: q.q, options: q.options })),
});
const deadlineOf = (t, a) => a.startedAt + t.minutes * 60000;
const grade = (t, a) => t.questions.reduce((s, q, i) => s + (a.answers[i] === q.answer ? 1 : 0), 0);
const resultOf = (t, a) => ({
  status: "done",
  score: a.score,
  count: t.questions.length,
  answers: a.answers,
  review: t.questions.map((q) => ({ answer: q.answer, explanation: q.explanation || "" })),
});

async function finalize(key, t, a) {
  if (a.status !== "done") {
    a.status = "done";
    a.score = grade(t, a);
    a.endedAt = Date.now();
    await st("attempts").setJSON(key, a);
  }
  return a;
}

async function loadAttempt(aid) {
  const [code, nk, sid] = String(aid || "").split("~");
  if (!code || !nk || !sid) return null;
  const t = await st("tests").get(code, { type: "json" });
  if (!t) return null;
  const key = `${code}/${nk}`;
  const a = await st("attempts").get(key, { type: "json" });
  if (!a || a.sid !== sid) return null;
  return { t, a, key };
}

export default async (req) => {
  const url = new URL(req.url);
  const p = url.pathname.replace(/^\/api/, "").replace(/\/+$/, "") || "/";
  const m = req.method;
  let body = {};
  if (m === "POST") {
    try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  }

  try {
    /* ---------- teacher accounts ---------- */
    if (p === "/register" && m === "POST") {
      const email = String(body.email || "").trim().toLowerCase();
      const pw = String(body.password || "");
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "bad_email" }, 400);
      if (pw.length < 8) return json({ error: "weak" }, 400);
      if (process.env.INVITE_CODE && body.invite !== process.env.INVITE_CODE) return json({ error: "invite" }, 403);
      const users = st("users");
      if (await users.get(email, { type: "json" })) return json({ error: "exists" }, 409);
      await users.setJSON(email, { email, ...hashPassword(pw), createdAt: Date.now() });
      return json({ token: sign({ email, exp: Date.now() + 30 * 864e5 }), email });
    }
    if (p === "/login" && m === "POST") {
      const email = String(body.email || "").trim().toLowerCase();
      const rec = await st("users").get(email, { type: "json" });
      if (!rec || !checkPassword(String(body.password || ""), rec)) return json({ error: "bad_login" }, 401);
      return json({ token: sign({ email, exp: Date.now() + 30 * 864e5 }), email });
    }
    if (p === "/config" && m === "GET") {
      return json({ invite: !!process.env.INVITE_CODE });
    }

    /* ---------- teacher: tests ---------- */
    if (p === "/tests" && m === "POST") {
      const u = teacherOf(req);
      if (!u) return json({ error: "auth" }, 401);
      const qs = (Array.isArray(body.questions) ? body.questions : [])
        .filter((q) => q && typeof q.q === "string" && Array.isArray(q.options) && q.options.length === 4 && Number.isInteger(q.answer) && q.answer >= 0 && q.answer < 4)
        .slice(0, 30)
        .map((q) => ({ q: String(q.q).slice(0, 1000), options: q.options.map((o) => String(o).slice(0, 500)), answer: q.answer, explanation: String(q.explanation || "").slice(0, 500) }));
      if (!qs.length) return json({ error: "empty" }, 400);
      const minutes = Math.min(180, Math.max(1, Math.round(Number(body.minutes)) || qs.length));
      const tests = st("tests");
      let code = "";
      for (let i = 0; i < 8; i++) {
        code = newCode();
        if (!(await tests.get(code))) break;
      }
      const t = { code, owner: u.email, title: String(body.title || "Test").trim().slice(0, 80) || "Test", questions: qs, minutes, createdAt: Date.now() };
      await tests.setJSON(code, t);
      const owners = st("owners");
      const idx = (await owners.get(u.email, { type: "json" })) || { codes: [] };
      idx.codes.unshift(code);
      await owners.setJSON(u.email, idx);
      return json({ code });
    }
    if (p === "/tests" && m === "GET") {
      const u = teacherOf(req);
      if (!u) return json({ error: "auth" }, 401);
      const idx = (await st("owners").get(u.email, { type: "json" })) || { codes: [] };
      const list = [];
      for (const c of idx.codes.slice(0, 100)) {
        const t = await st("tests").get(c, { type: "json" });
        if (t) list.push({ code: t.code, title: t.title, count: t.questions.length, minutes: t.minutes, createdAt: t.createdAt });
      }
      return json({ tests: list });
    }
    let mm;
    if ((mm = /^\/job\/([A-Za-z0-9-]+)$/.exec(p)) && m === "GET") {
      const u = teacherOf(req);
      if (!u) return json({ error: "auth" }, 401);
      const j = await st("jobs").get(mm[1], { type: "json" });
      if (!j) return json({ status: "waiting" });
      if (j.owner !== u.email) return json({ error: "auth" }, 403);
      return json(j);
    }
    if ((mm = /^\/monitor\/([A-Z0-9]{4,12})$/.exec(p)) && m === "GET") {
      const u = teacherOf(req);
      if (!u) return json({ error: "auth" }, 401);
      const t = await st("tests").get(mm[1], { type: "json" });
      if (!t || t.owner !== u.email) return json({ error: "not_found" }, 404);
      const store = st("attempts");
      const { blobs } = await store.list({ prefix: mm[1] + "/" });
      const rows = [];
      for (const b of blobs) {
        const a = await store.get(b.key, { type: "json" });
        if (!a) continue;
        const answered = Object.keys(a.answers || {}).length;
        rows.push({ name: a.name, answered, correct: grade(t, a), viol: a.viol || 0, status: a.status });
      }
      return json({ title: t.title, count: t.questions.length, rows });
    }

    /* ---------- student ---------- */
    if (p === "/join" && m === "POST") {
      const code = String(body.code || "").trim().toUpperCase();
      const name = String(body.name || "").trim().slice(0, 60);
      if (!/^[A-Z0-9]{4,12}$/.test(code)) return json({ error: "not_found" }, 404);
      if (!name) return json({ error: "name" }, 400);
      const t = await st("tests").get(code, { type: "json" });
      if (!t) return json({ error: "not_found" }, 404);
      const nk = nameKey(name);
      const key = `${code}/${nk}`;
      const attempts = st("attempts");
      let a = await attempts.get(key, { type: "json" });
      if (a) {
        if (a.sid !== String(body.sid || "")) return json({ error: "name_taken" }, 409);
        if (a.status !== "done" && Date.now() > deadlineOf(t, a) + GRACE_MS) a = await finalize(key, t, a);
      } else {
        a = { code, name, sid: crypto.randomBytes(12).toString("hex"), startedAt: Date.now(), answers: {}, cur: 0, status: "active", viol: 0 };
        await attempts.setJSON(key, a);
      }
      const aid = `${code}~${nk}~${a.sid}`;
      const out = { aid, now: Date.now(), test: pub(t), name: a.name, startedAt: a.startedAt, answers: a.answers, cur: a.cur, viol: a.viol, status: a.status };
      if (a.status === "done") out.result = resultOf(t, a);
      return json(out);
    }
    if (p === "/save" && m === "POST") {
      const x = await loadAttempt(body.aid);
      if (!x) return json({ error: "not_found" }, 404);
      let { t, a, key } = x;
      if (a.status === "done") return json({ status: "done", result: resultOf(t, a) });
      if (Date.now() > deadlineOf(t, a) + GRACE_MS) {
        a = await finalize(key, t, a);
        return json({ status: "done", result: resultOf(t, a) });
      }
      const ans = {};
      const raw = body.answers && typeof body.answers === "object" ? body.answers : {};
      for (let i = 0; i < t.questions.length; i++) {
        const v = raw[i];
        if (Number.isInteger(v) && v >= 0 && v < 4) ans[i] = v;
      }
      a.answers = ans;
      if (Number.isInteger(body.cur) && body.cur >= 0 && body.cur < t.questions.length) a.cur = body.cur;
      await st("attempts").setJSON(key, a);
      return json({ status: "active", now: Date.now() });
    }
    if (p === "/violation" && m === "POST") {
      const x = await loadAttempt(body.aid);
      if (!x) return json({ error: "not_found" }, 404);
      let { t, a, key } = x;
      if (a.status === "done") return json({ status: "done", result: resultOf(t, a) });
      a.viol = (a.viol || 0) + 1;
      if (a.viol >= MAX_EXITS) {
        a = await finalize(key, t, a);
        return json({ status: "done", viol: a.viol, result: resultOf(t, a) });
      }
      await st("attempts").setJSON(key, a);
      return json({ status: "active", viol: a.viol });
    }
    if (p === "/finish" && m === "POST") {
      const x = await loadAttempt(body.aid);
      if (!x) return json({ error: "not_found" }, 404);
      const a = await finalize(x.key, x.t, x.a);
      return json({ status: "done", result: resultOf(x.t, a) });
    }
    return json({ error: "not_found" }, 404);
  } catch (e) {
    return json({ error: "server" }, 500);
  }
};
