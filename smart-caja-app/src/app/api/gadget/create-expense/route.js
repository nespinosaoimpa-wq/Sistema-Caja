import { NextResponse } from "next/server";
import { getGadgetSupabaseAdmin, verifyGadgetRequest } from "@/lib/gadget-auth";

export const dynamic = "force-dynamic";

export async function POST(req) {
  const rawBody = await req.text();
  const auth = verifyGadgetRequest(req, rawBody);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const supabase = getGadgetSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ error: "Supabase admin no configurado." }, { status: 500 });
  }

  let body;
  try {
    body = JSON.parse(rawBody || "{}");
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  const { description, amount, category = "General", payment_method = "cash", user_id = null } = body;
  if (!description || amount === undefined) {
    return NextResponse.json({ error: "Faltan campos requeridos: description, amount." }, { status: 400 });
  }

  const { data, error } = await supabase
    .from("expenses")
    .insert([{ description, amount: Number(amount), category, payment_method, user_id }])
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  return NextResponse.json({ ok: true, expense: data }, { status: 201 });
}
