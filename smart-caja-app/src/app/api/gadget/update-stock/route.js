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

  const { product_id, stock, delta } = body;
  if (!product_id || (stock === undefined && delta === undefined)) {
    return NextResponse.json(
      { error: "Faltan campos requeridos: product_id y (stock o delta)." },
      { status: 400 }
    );
  }

  let nextStock = stock !== undefined ? Number(stock) : null;
  if (nextStock === null) {
    const { data: current, error: fetchErr } = await supabase
      .from("products")
      .select("stock")
      .eq("id", product_id)
      .single();
    if (fetchErr || !current) {
      return NextResponse.json({ error: fetchErr?.message || "Producto no encontrado." }, { status: 404 });
    }
    nextStock = Number(current.stock || 0) + Number(delta);
  }

  const { data, error } = await supabase
    .from("products")
    .update({ stock: nextStock })
    .eq("id", product_id)
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  return NextResponse.json({ ok: true, product: data });
}
