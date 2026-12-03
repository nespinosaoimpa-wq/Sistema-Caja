import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { PLAN_PRICES, isConfiguredSecret } from '@/lib/billing/plans'
import { createHmac, timingSafeEqual } from 'crypto'
import * as React from 'react'
import { Resend } from 'resend'
import { WelcomeEmail } from '@/emails/WelcomeEmail'
import { PaymentFailedEmail } from '@/emails/PaymentFailedEmail'

const resend = new Resend(process.env.RESEND_API_KEY || 're_placeholder_key_for_build')

function getSupabaseAdmin() {
  return createAdminClient()
}

function verifySignature(req, body) {
  const secret = process.env.MERCADOPAGO_WEBHOOK_SECRET
  if (!isConfiguredSecret(secret)) {
    // Reject unsigned webhooks in production when secret is configured or missing on production deploys
    return process.env.NODE_ENV !== 'production'
  }

  const xSignature = req.headers.get('x-signature')
  const xRequestId = req.headers.get('x-request-id') || ''
  if (!xSignature) return false

  const parts = {}
  xSignature.split(',').forEach(part => {
    const [key, val] = part.split('=')
    if (key && val) parts[key.trim()] = val.trim()
  })

  const ts = parts.ts
  const v1 = parts.v1
  if (!ts || !v1) return false

  const url = new URL(req.url)
  const dataId = url.searchParams.get('data.id') || body.data?.id || ''
  const manifest = `id:${dataId};request-id:${xRequestId};ts:${ts};`
  const hmacHex = createHmac('sha256', secret).update(manifest).digest('hex')

  const a = Buffer.from(hmacHex, 'utf8')
  const b = Buffer.from(v1, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

const STATUS_MAP = {
  authorized: 'active',
  active: 'active',
  paused: 'suspended',
  cancelled: 'cancelled',
  pending: 'trial',
}

export async function POST(req) {
  // Always respond quickly to MP
  try {
    const rawBody = await req.text()
    let body
    try {
      body = JSON.parse(rawBody)
    } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }

    console.log(`[webhook] Received: type=${body.type} action=${body.action}`)

    // Verify HMAC signature
    if (!verifySignature(req, body)) {
      console.error('[webhook] Invalid or missing signature — rejecting request')
      return NextResponse.json({ error: 'Firma inválida' }, { status: 401 })
    }

    const supabaseAdmin = getSupabaseAdmin()
    if (!supabaseAdmin) {
      console.error('[webhook] SUPABASE_SERVICE_ROLE_KEY not configured')
      return NextResponse.json({ received: true })
    }

    const mpAccessToken = process.env.MERCADOPAGO_ACCESS_TOKEN
    if (!isConfiguredSecret(mpAccessToken)) {
      console.error('[webhook] MERCADOPAGO_ACCESS_TOKEN not configured')
      return NextResponse.json({ received: true })
    }

    // Handle subscription preapproval events
    if (body.type === 'subscription_preapproval' || body.type === 'preapproval') {
      const subscriptionId = body.data?.id
      if (!subscriptionId) {
        return NextResponse.json({ received: true })
      }

      // Fetch subscription details from MP
      const mpResponse = await fetch(`https://api.mercadopago.com/preapproval/${subscriptionId}`, {
        headers: { 'Authorization': `Bearer ${mpAccessToken}` },
      })

      if (!mpResponse.ok) {
        console.error(`[webhook] Failed to fetch preapproval ${subscriptionId}: ${mpResponse.status}`)
        return NextResponse.json({ received: true })
      }

      const subscription = await mpResponse.json()
      const externalRef = subscription.external_reference
      const mpStatus = subscription.status

      if (!externalRef || !externalRef.includes(':')) {
        console.warn(`[webhook] No valid external_reference for subscription ${subscriptionId}`)
        return NextResponse.json({ received: true })
      }

      const [tenantId, planId, couponId] = externalRef.split(':')
      const newStatus = STATUS_MAP[mpStatus] || 'trial'

      // Get current tenant status for audit & state check
      const { data: tenant } = await supabaseAdmin
        .from('tenants')
        .select('name, subscription_status, subscription_plan, mercadopago_subscription_id')
        .eq('id', tenantId)
        .single()

      if (tenant && tenant.subscription_status === newStatus && tenant.mercadopago_subscription_id === subscriptionId) {
        console.log(`[webhook] Subscription ${subscriptionId} already in status ${newStatus}`)
        return NextResponse.json({ received: true })
      }

      const statusBefore = tenant?.subscription_status || 'trial'

      // Update tenant
      const updateData = {
        subscription_status: newStatus,
        mercadopago_subscription_id: subscriptionId,
      }
      // Only change plan if activating and planId is valid
      if (newStatus === 'active' && planId && PLAN_PRICES[planId]) {
        updateData.subscription_plan = planId
      }
      if (newStatus === 'active' && couponId) {
        updateData.applied_coupon_id = couponId
      }

      const { error: updateError } = await supabaseAdmin
        .from('tenants')
        .update(updateData)
        .eq('id', tenantId)

      if (updateError) {
        console.error(`[webhook] Failed to update tenant ${tenantId}:`, updateError)
      } else {
        console.log(`[webhook] Tenant ${tenantId} updated: ${statusBefore} → ${newStatus}`)

        if (newStatus === 'active') {
          if (couponId) {
            const { data: couponData } = await supabaseAdmin
              .from('coupons')
              .select('uses_count')
              .eq('id', couponId)
              .single()
            if (couponData) {
              const { error: couponErr } = await supabaseAdmin
                .from('coupons')
                .update({ uses_count: (couponData.uses_count || 0) + 1 })
                .eq('id', couponId)
              if (couponErr) console.error('[webhook] Failed to update coupon uses count:', couponErr)
            }
          }

          // Check if this tenant was referred and update referral status to paid
          const { data: referral } = await supabaseAdmin
            .from('referrals')
            .select('*')
            .eq('referred_tenant_id', tenantId)
            .eq('status', 'registered')
            .maybeSingle()

          if (referral) {
            const { error: refErr } = await supabaseAdmin
              .from('referrals')
              .update({ status: 'paid', updated_at: new Date().toISOString() })
              .eq('id', referral.id)
            if (refErr) console.error('[webhook] Failed to update referral status:', refErr)
          }
        }

        // Send welcome email if newly active
        if (statusBefore !== 'active' && newStatus === 'active') {
          const userEmail = subscription.payer_email
          if (userEmail && isConfiguredSecret(process.env.RESEND_API_KEY)) {
            await resend.emails.send({
              from: 'Smart Caja <hola@cajasmart.com.ar>',
              to: userEmail,
              subject: '¡Suscripción Activada en Smart Caja!',
              react: React.createElement(WelcomeEmail, { userName: tenant?.name || 'Emprendedor', planName: planId })
            }).catch(err => console.error('[webhook] Failed to send welcome email', err))
          }
        }
      }

      // Log audit event safely without PostgrestBuilder .catch()
      const { error: auditErr } = await supabaseAdmin.from('subscription_events').insert({
        tenant_id: tenantId,
        event_type: `subscription_${mpStatus}`,
        mp_subscription_id: subscriptionId,
        plan_id: planId,
        amount: subscription.auto_recurring?.transaction_amount,
        status_before: statusBefore,
        status_after: newStatus,
        raw_payload: subscription,
      })
      if (auditErr) console.warn('[webhook] Audit log failed:', auditErr.message)
    }

    // Handle authorized payment events (monthly charge confirmations)
    if (body.type === 'subscription_authorized_payment') {
      const paymentId = body.data?.id
      if (paymentId) {
        const mpResponse = await fetch(`https://api.mercadopago.com/authorized_payments/${paymentId}`, {
          headers: { 'Authorization': `Bearer ${mpAccessToken}` },
        })

        if (mpResponse.ok) {
          const payment = await mpResponse.json()
          const subscriptionId = payment.preapproval_id

          if (subscriptionId) {
            const { data: tenant } = await supabaseAdmin
              .from('tenants')
              .select('id, name, subscription_plan')
              .eq('mercadopago_subscription_id', subscriptionId)
              .single()

            if (tenant) {
              const isRejected = ['rejected', 'cancelled', 'refunded', 'charged_back'].includes(payment.status)
              const { error: payLogErr } = await supabaseAdmin.from('subscription_events').insert({
                tenant_id: tenant.id,
                event_type: payment.status === 'approved' ? 'payment_approved' : `payment_${payment.status || 'failed'}`,
                mp_subscription_id: subscriptionId,
                mp_payment_id: String(paymentId),
                plan_id: tenant.subscription_plan,
                amount: payment.transaction_amount,
                status_before: 'active',
                status_after: isRejected ? 'suspended' : 'active',
                raw_payload: payment,
              })
              if (payLogErr) console.warn('[webhook] Payment audit failed:', payLogErr.message)

              // Only suspend tenant on actual payment rejection/cancellation
              if (isRejected) {
                await supabaseAdmin
                  .from('tenants')
                  .update({ subscription_status: 'suspended' })
                  .eq('id', tenant.id)
                console.log(`[webhook] Tenant ${tenant.id} suspended due to failed payment (${payment.status})`)

                const userEmail = payment.payer?.email
                if (userEmail && isConfiguredSecret(process.env.RESEND_API_KEY)) {
                  await resend.emails.send({
                    from: 'Smart Caja <hola@cajasmart.com.ar>',
                    to: userEmail,
                    subject: 'Problema con tu pago en Smart Caja',
                    react: React.createElement(PaymentFailedEmail, { userName: tenant?.name || 'Emprendedor' })
                  }).catch(err => console.error('[webhook] Failed to send payment failed email', err))
                }
              }
            }
          }
        }
      }
    }

    return NextResponse.json({ received: true })

  } catch (error) {
    console.error('[webhook] Unexpected error:', error)
    // Always return 200 to prevent MP from retrying on our errors
    return NextResponse.json({ received: true })
  }
}
