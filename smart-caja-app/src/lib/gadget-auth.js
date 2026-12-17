import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";

function base64UrlToBuffer(str) {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  return Buffer.from(str.replace(/-/g, "+").replace(/_/g, "/") + pad, "base64");
}

function verifyHs256Jwt(token, secret) {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${header}.${body}`)
    .digest();
  const actual = base64UrlToBuffer(sig);
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    return null;
  }
  try {
    const payload = JSON.parse(base64UrlToBuffer(body).toString("utf8"));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function verifyGadgetRequest(req, rawBody) {
  const secret = process.env.GADGET_HMAC_SECRET?.trim();
  if (!secret) {
    return { ok: false, status: 500, error: "GADGET_HMAC_SECRET no configurado." };
  }

  const authHeader = req.headers.get("authorization") || "";
  if (authHeader.startsWith("Bearer ")) {
    const payload = verifyHs256Jwt(authHeader.slice(7).trim(), secret);
    if (payload) return { ok: true, payload };
  }

  const sigHeader = req.headers.get("x-gadget-signature") || "";
  if (sigHeader) {
    const expected = crypto
      .createHmac("sha256", secret)
      .update(rawBody || "")
      .digest("hex");
    const cleanSig = sigHeader.replace(/^sha256=/, "").trim();
    if (
      expected.length === cleanSig.length &&
      crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(cleanSig))
    ) {
      return { ok: true, payload: {} };
    }
  }

  return { ok: false, status: 401, error: "Firma o token de Gadget inválido." };
}

export function getGadgetSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}
