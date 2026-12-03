import { createAdminClient } from '@/lib/supabase/admin'
import { NextResponse } from 'next/server'

export async function POST(request) {
  try {
    const body = await request.json()
    const {
      tenant_id,
      customer_name,
      customer_phone,
      customer_email,
      customer_address,
      delivery_mode,
      items,
      notes,
    } = body

    if (!tenant_id || !customer_name || !customer_phone || !Array.isArray(items) || items.length === 0) {
      return NextResponse.json({ error: 'Datos incompletos' }, { status: 400 })
    }

    const supabase = createAdminClient()

    // Verify tenant is enabled and subscription is not suspended/cancelled
    const { data: tenant } = await supabase
      .from('tenants')
      .select('id, name, ecommerce_enabled, ecommerce_whatsapp, subscription_status')
      .eq('id', tenant_id)
      .single()

    if (!tenant?.ecommerce_enabled) {
      return NextResponse.json({ error: 'E-commerce no habilitado' }, { status: 403 })
    }
    if (tenant.subscription_status === 'suspended' || tenant.subscription_status === 'cancelled') {
      return NextResponse.json({ error: 'Esta tienda se encuentra temporalmente inactiva' }, { status: 403 })
    }

    // Load authoritative product & variant records from database to prevent client-side price tampering
    const productIds = [...new Set(items.map(i => i.product_id).filter(Boolean))]
    if (productIds.length === 0) {
      return NextResponse.json({ error: 'Productos inválidos en el pedido' }, { status: 400 })
    }

    let { data: dbProducts, error: prodErr } = await supabase
      .from('products')
      .select('id, name, sale_price, offer_price, stock_quantity, control_stock, product_variants(id, size, color, extra_price, offer_price, stock_quantity)')
      .eq('tenant_id', tenant_id)
      .eq('is_active', true)
      .eq('show_in_store', true)
      .in('id', productIds)

    if (prodErr && (prodErr.code === '42703' || prodErr.code === 'PGRST204' || prodErr.message?.includes('offer_price'))) {
      const fallbackProdRes = await supabase
        .from('products')
        .select('id, name, sale_price, stock_quantity, control_stock, product_variants(id, size, color, extra_price, stock_quantity)')
        .eq('tenant_id', tenant_id)
        .eq('is_active', true)
        .eq('show_in_store', true)
        .in('id', productIds)
      dbProducts = fallbackProdRes.data
      prodErr = fallbackProdRes.error
    }

    if (prodErr) throw prodErr

    const productMap = new Map((dbProducts || []).map(p => [p.id, p]))
    const verifiedItems = []

    for (const reqItem of items) {
      const qty = parseFloat(reqItem.qty)
      if (!reqItem.product_id || isNaN(qty) || qty <= 0) {
        return NextResponse.json({ error: 'Cantidad o producto inválido en el carrito' }, { status: 400 })
      }

      const dbProd = productMap.get(reqItem.product_id)
      if (!dbProd) {
        return NextResponse.json({ error: 'Uno de los productos del carrito ya no está disponible' }, { status: 400 })
      }

      let basePrice = dbProd.offer_price > 0 ? Number(dbProd.offer_price) : Number(dbProd.sale_price || 0)
      let variantLabel = reqItem.variant_label || null
      let availableStock = Number(dbProd.stock_quantity || 0)

      if (reqItem.variant_id) {
        const dbVar = (dbProd.product_variants || []).find(v => v.id === reqItem.variant_id)
        if (!dbVar) {
          return NextResponse.json({ error: `Variante no disponible para ${dbProd.name}` }, { status: 400 })
        }
        if (dbVar.offer_price > 0) {
          basePrice = Number(dbVar.offer_price)
        } else {
          basePrice = Number(dbProd.sale_price || 0) + Number(dbVar.extra_price || 0)
        }
        variantLabel = [dbVar.size, dbVar.color].filter(Boolean).join(' / ') || variantLabel
        availableStock = Number(dbVar.stock_quantity || 0)
      }

      if (dbProd.control_stock !== false && qty > availableStock) {
        return NextResponse.json({ error: `Stock insuficiente para ${dbProd.name}` }, { status: 400 })
      }

      verifiedItems.push({
        product_id: dbProd.id,
        variant_id: reqItem.variant_id || null,
        name: dbProd.name,
        qty,
        unit_price: Math.max(0, basePrice),
        variant_label: variantLabel,
      })
    }

    // Compute authoritative totals server-side
    const subtotal = verifiedItems.reduce((sum, item) => sum + (item.unit_price * item.qty), 0)
    const total = subtotal

    const { count } = await supabase
      .from('online_orders')
      .select('*', { count: 'exact', head: true })
      .eq('tenant_id', tenant_id)

    const suffix = Math.random().toString(36).slice(2, 5).toUpperCase()
    const orderNumber = `WEB-${String((count || 0) + 1).padStart(4, '0')}-${suffix}`

    const { data: order, error } = await supabase
      .from('online_orders')
      .insert({
        tenant_id,
        order_number: orderNumber,
        customer_name: String(customer_name).trim(),
        customer_phone: String(customer_phone).trim(),
        customer_email: customer_email ? String(customer_email).trim() : null,
        customer_address: customer_address ? String(customer_address).trim() : null,
        delivery_mode: delivery_mode || 'pickup',
        items: verifiedItems,
        subtotal,
        total,
        notes: notes ? String(notes).trim() : null,
        status: 'pending',
        payment_status: 'unpaid',
        source: 'online',
      })
      .select()
      .single()

    if (error) throw error

    const itemsList = verifiedItems
      .map(i => `• ${i.name}${i.variant_label ? ` (${i.variant_label})` : ''} x${i.qty} = $${(i.unit_price * i.qty).toLocaleString('es-AR')}`)
      .join('\n')

    const waMessage = encodeURIComponent(
      `🛒 *Nuevo pedido ${orderNumber}*\n\n` +
      `👤 *Cliente:* ${String(customer_name).trim()}\n` +
      `📞 *Tel:* ${String(customer_phone).trim()}\n` +
      (delivery_mode === 'delivery' ? `📍 *Dirección:* ${customer_address || 'Sin especificar'}\n` : `🏪 *Retira en local*\n`) +
      `\n*Productos:*\n${itemsList}\n\n` +
      `💰 *Total: $${total.toLocaleString('es-AR')}*\n` +
      (notes ? `📝 *Nota:* ${notes}\n` : '') +
      `\n_Pedido recibido desde la tienda online_`
    )

    const waPhone = tenant.ecommerce_whatsapp?.replace(/\D/g, '') || ''
    const waLink = waPhone ? `https://wa.me/${waPhone}?text=${waMessage}` : null

    return NextResponse.json({
      success: true,
      order_id: order.id,
      order_number: orderNumber,
      total,
      wa_link: waLink,
    })
  } catch (error) {
    console.error('[API tienda order]', error)
    return NextResponse.json({ error: 'Error al procesar el pedido' }, { status: 500 })
  }
}
