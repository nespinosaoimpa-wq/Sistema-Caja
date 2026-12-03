import { NextResponse } from 'next/server'
import { getAuthenticatedContext, requireTenantAccess } from '@/lib/auth/serverAuth'
import {
  PLAN_PRICES,
  isConfiguredSecret,
  getCanonicalOrigin,
  validateAndApplyCoupon,
} from '@/lib/billing/plans'

export async function createMercadoPagoSubscription(req, rawBody) {
  const mpAccessToken = process.env.MERCADOPAGO_ACCESS_TOKEN
  if (!isConfiguredSecret(mpAccessToken)) {
    return NextResponse.json(
      { error: 'El sistema de pagos aún no está configurado. Contactá al administrador.' },
      { status: 503 }
    )
  }

  const auth = await getAuthenticatedContext()
  if (auth.error) {
    return NextResponse.json({ error: auth.error }, { status: auth.status })
  }

  const planId = rawBody.planId || rawBody.plan
  const tenantId = rawBody.tenantId || rawBody.tenant_id || auth.profile?.tenant_id
  const email = rawBody.email || auth.user.email
  const couponCode = rawBody.couponCode

  if (!planId || !PLAN_PRICES[planId]) {
    return NextResponse.json({ error: 'Plan inválido' }, { status: 400 })
  }
  if (!tenantId || !email) {
    return NextResponse.json({ error: 'Datos de cuenta incompletos' }, { status: 400 })
  }

  const access = requireTenantAccess(auth.profile, {
    tenantId,
    allowedRoles: ['owner', 'admin'],
  })
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status })
  }

  const plan = PLAN_PRICES[planId]
  const couponRes = await validateAndApplyCoupon(auth.supabaseAdmin, couponCode, plan.price)
  if (couponRes.error) {
    return NextResponse.json({ error: couponRes.error }, { status: couponRes.status || 400 })
  }

  const appliedCoupon = couponRes.coupon
  const price = couponRes.finalPrice
  const origin = getCanonicalOrigin(req)
  const externalReference = appliedCoupon
    ? `${tenantId}:${planId}:${appliedCoupon.id}`
    : `${tenantId}:${planId}`

  const preapprovalBody = {
    payer_email: email,
    reason: `Smart Caja — Plan ${plan.name}${appliedCoupon ? ' (Promo)' : ''}`,
    external_reference: externalReference,
    back_url: `${origin}/billing/success?plan=${planId}`,
    auto_recurring: {
      frequency: 1,
      frequency_type: 'months',
      transaction_amount: price,
      currency_id: 'ARS',
    },
    status: 'pending',
  }

  const response = await fetch('https://api.mercadopago.com/preapproval', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${mpAccessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(preapprovalBody),
  })

  const data = await response.json()
  if (!response.ok) {
    console.error('[billing/subscribe] MP API error:', JSON.stringify(data))
    return NextResponse.json(
      { error: 'Error al comunicarse con Mercado Pago. Intentá de nuevo.' },
      { status: 502 }
    )
  }

  const { error: eventErr } = await auth.supabaseAdmin.from('subscription_events').insert({
    tenant_id: tenantId,
    event_type: 'subscription_created',
    mp_subscription_id: data.id,
    plan_id: planId,
    amount: price,
    status_before: 'trial',
    status_after: 'pending',
    raw_payload: data,
  })
  if (eventErr) {
    console.warn('[billing/subscribe] Could not log event:', eventErr.message)
  }

  return NextResponse.json({
    init_point: data.init_point,
    preapproval_id: data.id,
  })
}

export async function POST(req) {
  try {
    const body = await req.json()
    return await createMercadoPagoSubscription(req, body)
  } catch (error) {
    console.error('[billing/subscribe] Unexpected error:', error)
    return NextResponse.json(
      { error: 'Error interno del servidor. Intentá de nuevo.' },
      { status: 500 }
    )
  }
}
