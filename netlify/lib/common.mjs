import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";

export const st = (name) => getStore({ name, consistency: "strong" });

export const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const secret = () => process.env.SESSION_SECRET || "";

export function sign(payload) {
  const b = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const m = crypto.createHmac("sha256", secret()).update(b).digest("base64url");
  return b + "." + m;
}

export function verify(token) {
  if (!token || !secret()) return null;
  const [b, m] = String(token).split(".");
  if (!b || !m) return null;
  const e = crypto.createHmac("sha256", secret()).update(b).digest("base64url");
  if (m.length !== e.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(m), Buffer.from(e))) return null;
  try {
    const p = JSON.parse(Buffer.from(b, "base64url").toString());
    return p.exp > Date.now() ? p : null;
  } catch {
    return null;
  }
}

export const teacherOf = (req) =>
  verify((req.headers.get("authorization") || "").replace(/^Bearer /, ""));

export function hashPassword(pw, salt = crypto.randomBytes(16).toString("hex")) {
  const h = crypto.scryptSync(pw, salt, 64).toString("hex");
  return { salt, h };
}

export function checkPassword(pw, rec) {
  const { h } = hashPassword(pw, rec.salt);
  const a = Buffer.from(h), b = Buffer.from(rec.h);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export const nameKey = (name) =>
  crypto
    .createHash("sha1")
    .update(String(name).trim().toLowerCase().replace(/\s+/g, " "))
    .digest("hex")
    .slice(0, 16);

export const day = () => new Date().toISOString().slice(0, 10);
