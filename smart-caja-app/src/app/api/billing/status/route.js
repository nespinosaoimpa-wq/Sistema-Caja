import { NextResponse } from 'next/server'
import { getAuthenticatedContext, requireTenantAccess } from '@/lib/auth/serverAuth'
import { isConfiguredSecret } from '@/lib/billing/plans'

export async function GET(req) {
  try {
    const auth = await getAuthenticatedContext()
    if (auth.error) {
      return NextResponse.json({ error: auth.error }, { status: auth.status })
    }

    const { searchParams } = new URL(req.url)
    const tenantId = searchParams.get('tenantId') || auth.profile?.tenant_id

    const access = requireTenantAccess(auth.profile, { tenantId })
    if (!access.ok) {
      return NextResponse.json({ error: access.error }, { status: access.status })
    }

    const { data: tenant, error } = await auth.supabaseAdmin
      .from('tenants')
      .select('subscription_status, subscription_plan, mercadopago_subscription_id')
      .eq('id', tenantId)
      .single()

    if (error || !tenant) {
      return NextResponse.json({ error: 'Tenant no encontrado' }, { status: 404 })
    }

    const mpAccessToken = process.env.MERCADOPAGO_ACCESS_TOKEN
    if (!tenant.mercadopago_subscription_id || tenant.subscription_status === 'trial' || !isConfiguredSecret(mpAccessToken)) {
      return NextResponse.json({
        status: tenant.subscription_status,
        plan: tenant.subscription_plan,
      })
    }

    const mpResponse = await fetch(`https://api.mercadopago.com/preapproval/${tenant.mercadopago_subscription_id}`, {
      headers: { 'Authorization': `Bearer ${mpAccessToken}` }
    })

    if (!mpResponse.ok) {
      return NextResponse.json({
        status: tenant.subscription_status,
        plan: tenant.subscription_plan,
        warning: 'No se pudo verificar con Mercado Pago en este momento'
      })
    }

    const subscription = await mpResponse.json()

    return NextResponse.json({
      status: tenant.subscription_status,
      plan: tenant.subscription_plan,
      mp_status: subscription.status,
      next_payment: subscription.next_payment_date,
      amount: subscription.auto_recurring?.transaction_amount,
    })
  } catch (error) {
    console.error('[billing/status] Error:', error)
    return NextResponse.json({ error: 'Error interno' }, { status: 500 })
  }
}
