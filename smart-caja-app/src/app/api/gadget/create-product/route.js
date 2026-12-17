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

  const { name, price, stock = 0, cost = 0, sku = null, category = null, user_id = null } = body;
  if (!name || price === undefined) {
    return NextResponse.json({ error: "Faltan campos requeridos: name, price." }, { status: 400 });
  }

  const { data, error } = await supabase
    .from("products")
    .insert([{ name, price: Number(price), stock: Number(stock), cost: Number(cost), sku, category, user_id }])
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  return NextResponse.json({ ok: true, product: data }, { status: 201 });
}
