if (typeof globalThis.WebSocket === 'undefined') {
  globalThis.WebSocket = class DummyWebSocket {}
}

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { generateSlug } from '@/lib/utils/formatters'
import { getInitialCategories } from '@/lib/config/rubroConfig'
import { normalizeSignupPlan, TRIAL_DAYS } from '@/lib/billing/plans'
import { randomUUID } from 'crypto'

export async function POST(request) {
  try {
    const body = await request.json()
    const {
      userId: bodyUserId,
      email: bodyEmail,
      business_name,
      business_type,
      full_name,
      phone,
      refCode,
      subscription_plan
    } = body

    const supabaseAdmin = createAdminClient()

    // Prefer authenticated session; fallback only verifies a newly created Auth user without an existing profile.
    const supabase = await createClient()
    const { data: { user: sessionUser } } = await supabase.auth.getUser()

    let verifiedUserId = sessionUser?.id || null
    let verifiedEmail = sessionUser?.email?.trim().toLowerCase() || null

    if (!verifiedUserId) {
      if (!bodyUserId || !bodyEmail) {
        return Response.json({ error: 'No autenticado' }, { status: 401 })
      }
      const { data: adminUserRes, error: adminUserErr } = await supabaseAdmin.auth.admin.getUserById(bodyUserId)
      const authRecord = adminUserRes?.user
      if (adminUserErr || !authRecord || authRecord.email?.trim().toLowerCase() !== String(bodyEmail).trim().toLowerCase()) {
        return Response.json({ error: 'No autenticado o usuario inválido' }, { status: 401 })
      }
      verifiedUserId = authRecord.id
      verifiedEmail = authRecord.email.trim().toLowerCase()
    }

    const { data: existingProfile } = await supabaseAdmin
      .from('profiles')
      .select('id, tenant_id, tenants(id, name)')
      .eq('id', verifiedUserId)
      .maybeSingle()

    if (existingProfile?.tenant_id && existingProfile?.tenants?.id) {
      return Response.json({ success: true })
    }

    // Only authenticated sessions may clean up orphan profile references on self-heal
    if (sessionUser && existingProfile && !existingProfile?.tenants?.id) {
      await supabaseAdmin.from('profiles').delete().eq('id', verifiedUserId)
    }

    const tenantId = randomUUID()
    let referredById = null
    let referrerTenantId = null

    if (refCode) {
      const { data: refTenant } = await supabaseAdmin
        .from('tenants')
        .select('id')
        .eq('referral_code', String(refCode).trim().toUpperCase())
        .maybeSingle()

      if (refTenant) {
        referredById = refTenant.id
        referrerTenantId = refTenant.id
      }
    }

    const safeBusinessName = String(business_name || 'Mi Comercio').trim() || 'Mi Comercio'
    const slug = generateSlug(safeBusinessName) + '-' + Math.random().toString(36).slice(2, 6)

    const trialEndsAt = new Date()
    trialEndsAt.setDate(trialEndsAt.getDate() + TRIAL_DAYS)

    const { error: tenantError } = await supabaseAdmin
      .from('tenants')
      .insert({
        id: tenantId,
        name: safeBusinessName,
        slug,
        business_type: business_type || 'general',
        email: verifiedEmail,
        phone: phone || '',
        subscription_plan: normalizeSignupPlan(subscription_plan),
        referred_by_id: referredById,
        trial_ends_at: trialEndsAt.toISOString(),
      })

    if (tenantError) {
      console.error('[API Onboard] Tenant insert error:', tenantError)
      return Response.json({ error: `Error al crear comercio: ${tenantError.message}` }, { status: 400 })
    }

    const { error: profileError } = await supabaseAdmin
      .from('profiles')
      .insert({
        id: verifiedUserId,
        tenant_id: tenantId,
        full_name: full_name || 'Propietario',
        email: verifiedEmail,
        role: 'owner',
        is_active: true
      })

    if (profileError) {
      console.error('[API Onboard] Owner profile insert error:', profileError)
      await supabaseAdmin.from('tenants').delete().eq('id', tenantId)
      return Response.json({ error: `Error al crear perfil: ${profileError.message}` }, { status: 400 })
    }

    if (referrerTenantId) {
      await supabaseAdmin.from('referrals').insert({
        referrer_tenant_id: referrerTenantId,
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

    return Response.json({ success: true })
  } catch (err) {
    console.error('[API Onboard] Global exception caught:', err)
    return Response.json({ error: err.message || 'Excepción interna en servidor' }, { status: 500 })
  }
}
