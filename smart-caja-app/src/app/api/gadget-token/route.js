import crypto from "node:crypto";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

function base64Url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function signHs256Jwt(payload, secret) {
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64Url(JSON.stringify(payload));
  const sig = crypto
    .createHmac("sha256", secret)
    .update(`${header}.${body}`)
    .digest("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
  return `${header}.${body}.${sig}`;
}

export async function GET(req) {
  const secret = process.env.GADGET_HMAC_SECRET?.trim();
  if (!secret) {
    return NextResponse.json(
      { error: "Falta configurar GADGET_HMAC_SECRET en SmartCaja." },
      { status: 500 }
    );
  }

  const now = Math.floor(Date.now() / 1000);
  // Uses operator/session headers if present, or default local tenant
  const userId = req.headers.get("x-user-id") || "smartcaja_operator";
  const tenantId = req.headers.get("x-tenant-id") || "smartcaja_main";
  const role = req.headers.get("x-user-role") || "admin";

  const token = signHs256Jwt(
    {
      iss: "smartcaja",
      aud: "agentepro",
      sub: userId,
      tenantId,
      role,
      iat: now,
      exp: now + 300,
    },
    secret
  );

  return new NextResponse(token, {
    status: 200,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
