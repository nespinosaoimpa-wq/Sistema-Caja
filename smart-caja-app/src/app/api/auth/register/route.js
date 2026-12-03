if (typeof globalThis.WebSocket === 'undefined') {
  globalThis.WebSocket = class DummyWebSocket {}
}

import { createAdminClient } from '@/lib/supabase/admin'
import { generateSlug } from '@/lib/utils/formatters'
import { getInitialCategories } from '@/lib/config/rubroConfig'
import { normalizeSignupPlan, TRIAL_DAYS } from '@/lib/billing/plans'
import { randomUUID } from 'crypto'

export async function POST(request) {
  try {
    const {
      email,
      password,
      full_name,
      phone,
      business_name,
      business_type,
      subscription_plan,
      refCode,
    } = await request.json()

    if (!email || !password) {
      return Response.json({ error: 'Faltan parámetros obligatorios (email o contraseña)' }, { status: 400 })
    }

    const supabaseAdmin = createAdminClient()
    const emailNormalized = email.trim().toLowerCase()

    // 1. Create new user cleanly (never overwrite an existing Auth account password)
    const { data: userData, error: createError } = await supabaseAdmin.auth.admin.createUser({
      email: emailNormalized,
      password: password,
      email_confirm: true,
      user_metadata: { full_name: full_name || '' }
    })

    if (createError) {
      if (createError.message.includes('already registered') || createError.message.includes('already exists')) {
        return Response.json({ error: 'Este correo electrónico ya está registrado. Por favor, iniciá sesión.' }, { status: 400 })
      }
      return Response.json({ error: createError.message || 'Error al crear usuario en autenticación' }, { status: 400 })
    }

    const userId = userData.user?.id
    if (!userId) {
      return Response.json({ error: 'No se pudo obtener el identificador de usuario.' }, { status: 500 })
    }

    // 2. Provision owner profile & tenant server-side
    const tenantId = randomUUID()
    const slug = generateSlug(business_name || 'Mi Comercio') + '-' + Math.random().toString(36).slice(2, 6)

    let referredById = null
    if (refCode) {
      const { data: refTenant } = await supabaseAdmin
        .from('tenants')
        .select('id')
        .eq('referral_code', String(refCode).trim().toUpperCase())
        .maybeSingle()
      if (refTenant) referredById = refTenant.id
    }

    const trialEndsAt = new Date()
    trialEndsAt.setDate(trialEndsAt.getDate() + TRIAL_DAYS)

    const { error: tenantError } = await supabaseAdmin
      .from('tenants')
      .insert({
        id: tenantId,
        name: business_name || 'Mi Comercio',
        slug,
        business_type: business_type || 'general',
        email: emailNormalized,
        phone: phone || '',
        subscription_plan: normalizeSignupPlan(subscription_plan),
        referred_by_id: referredById,
        trial_ends_at: trialEndsAt.toISOString(),
      })

    if (tenantError) {
      console.error('[API Register] Tenant insert error:', tenantError)
      await supabaseAdmin.auth.admin.deleteUser(userId)
      return Response.json({ error: `Error al crear comercio: ${tenantError.message}` }, { status: 400 })
    }

    const { error: profileError } = await supabaseAdmin
      .from('profiles')
      .insert({
        id: userId,
        tenant_id: tenantId,
        full_name: full_name || 'Propietario',
        email: emailNormalized,
        role: 'owner',
        is_active: true
      })

    if (profileError) {
      console.error('[API Register] Owner profile insert error:', profileError)
      await supabaseAdmin.from('tenants').delete().eq('id', tenantId)
      await supabaseAdmin.auth.admin.deleteUser(userId)
      return Response.json({ error: `Error al crear perfil: ${profileError.message}` }, { status: 400 })
    }

    if (referredById) {
      await supabaseAdmin.from('referrals').insert({
        referrer_tenant_id: referredById,
        referred_tenant_id: tenantId,
        status: 'registered'
      })
    }

    const initialCategories = getInitialCategories(business_type || 'general')
    const categoriesToInsert = initialCategories.map(cat => ({
      tenant_id: tenantId,
      name: cat.name,
      icon: cat.icon,
      color: cat.color || '#7C3AED',
    }))

    await supabaseAdmin.from('categories').insert(categoriesToInsert)

    return Response.json({ success: true, email: emailNormalized })
  } catch (err) {
    console.error('[API Register] Exception:', err)
    return Response.json({ error: err.message || 'Excepción interna en servidor.' }, { status: 500 })
  }
}
