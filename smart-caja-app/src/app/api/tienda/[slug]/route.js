import { createAdminClient } from '@/lib/supabase/admin'
import { NextResponse } from 'next/server'

export async function GET(request, { params }) {
  try {
    const { slug } = await params
    
    // Create admin client to bypass RLS for public storefront
    const supabase = createAdminClient()

    // Get tenant by slug (no auth required — public endpoint)
    let { data: tenant, error: tenantError } = await supabase
      .from('tenants')
      .select('id, name, slug, business_type, logo_url, ecommerce_enabled, ecommerce_description, ecommerce_banner, ecommerce_delivery_modes, theme_config, ecommerce_hours, ecommerce_show_out_of_stock')
      .eq('slug', slug)
      .maybeSingle()

    if (tenantError && (tenantError.code === '42703' || tenantError.code === 'PGRST204' || tenantError.message?.includes('ecommerce_hours'))) {
      const fallbackRes = await supabase
        .from('tenants')
        .select('id, name, slug, business_type, logo_url, ecommerce_enabled, ecommerce_description, ecommerce_banner, ecommerce_delivery_modes, theme_config')
        .eq('slug', slug)
        .maybeSingle()
      tenant = fallbackRes.data
      tenantError = fallbackRes.error
    }

    if (tenantError || !tenant) {
      return NextResponse.json({ error: 'Tienda no encontrada' }, { status: 404 })
    }

    if (!tenant.ecommerce_enabled) {
      return NextResponse.json({ error: 'Esta tienda no está disponible' }, { status: 403 })
    }

    const showOutOfStock = tenant.ecommerce_show_out_of_stock !== undefined
      ? tenant.ecommerce_show_out_of_stock
      : tenant.theme_config?.ecommerce_show_out_of_stock

    // Get public products
    let query = supabase
      .from('products')
      .select(`
        id, name, description, sale_price, offer_price, image_url, category_id,
        unit_type, unit_label, stock_quantity, barcode, has_variants,
        categories!products_category_id_fkey(name, icon, color),
        product_variants(id, size, color, color_hex, stock_quantity, extra_price, offer_price)
      `)
      .eq('tenant_id', tenant.id)
      .eq('is_active', true)
      .eq('show_in_store', true)

    if (showOutOfStock === false) {
      query = query.gt('stock_quantity', 0)
    }

    let { data: products, error: productsError } = await query.order('name')

    if (productsError && (productsError.code === '42703' || productsError.code === 'PGRST204' || productsError.message?.includes('offer_price'))) {
      let fallbackQuery = supabase
        .from('products')
        .select(`
          id, name, description, sale_price, image_url, category_id,
          unit_type, unit_label, stock_quantity, barcode, has_variants,
          categories!products_category_id_fkey(name, icon, color),
          product_variants(id, size, color, color_hex, stock_quantity, extra_price)
        `)
        .eq('tenant_id', tenant.id)
        .eq('is_active', true)
        .eq('show_in_store', true)

      if (showOutOfStock === false) {
        fallbackQuery = fallbackQuery.gt('stock_quantity', 0)
      }

      const res = await fallbackQuery.order('name')
      products = res.data
      productsError = res.error
    }

    if (productsError) throw productsError

    return NextResponse.json({
      tenant: {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        business_type: tenant.business_type,
        logo_url: tenant.logo_url,
        ecommerce_description: tenant.ecommerce_description,
        ecommerce_banner: tenant.ecommerce_banner,
        ecommerce_delivery_modes: tenant.ecommerce_delivery_modes || ['pickup'],
        primary_color: tenant.theme_config?.primary_color || '#7C3AED',
        ecommerce_hours: tenant.ecommerce_hours || tenant.theme_config?.ecommerce_hours || null,
        ecommerce_show_out_of_stock: showOutOfStock !== false,
      },
      products: products || [],
    })
  } catch (error) {
    console.error('[API tienda slug]', error)
    return NextResponse.json({ error: 'Error interno' }, { status: 500 })
  }
}
