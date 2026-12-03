/**
 * Shared subscription plans, trial duration, and Mercado Pago helper configuration.
 */
export const TRIAL_DAYS = 15

export const ALLOWED_SIGNUP_PLANS = ['professional', 'enterprise']

export const PLAN_PRICES = {
  basic: { name: 'Profesional', price: 60000 },
  professional: { name: 'Profesional', price: 60000 },
  enterprise: { name: 'Empresa', price: 100000 },
}

export function normalizeSignupPlan(planId) {
  if (planId && ALLOWED_SIGNUP_PLANS.includes(String(planId).toLowerCase())) {
    return String(planId).toLowerCase()
  }
  return 'professional'
}

export function isConfiguredSecret(value) {
  return Boolean(value && typeof value === 'string' && !value.startsWith('YOUR_'))
}

export function getCanonicalOrigin(req) {
  if (process.env.NEXT_PUBLIC_APP_URL) {
    return process.env.NEXT_PUBLIC_APP_URL.replace(/\/$/, '')
  }
  if (req) {
    return new URL(req.url).origin
  }
  return 'http://localhost:3000'
}

/**
 * Validates a coupon record against expiry and max_uses and computes the discounted price.
 */
export async function validateAndApplyCoupon(supabaseAdmin, couponCode, basePrice) {
  if (!couponCode || !String(couponCode).trim()) {
    return { coupon: null, finalPrice: basePrice, error: null }
  }

  const { data: coupon, error: couponError } = await supabaseAdmin
    .from('coupons')
    .select('*')
    .eq('code', String(couponCode).trim().toUpperCase())
    .single()

  if (couponError || !coupon) {
    return { coupon: null, finalPrice: basePrice, error: 'Cupón inválido', status: 400 }
  }

  if (coupon.expires_at && new Date(coupon.expires_at) < new Date()) {
    return { coupon: null, finalPrice: basePrice, error: 'El cupón ha expirado', status: 400 }
  }

  if (coupon.max_uses !== null && coupon.uses_count >= coupon.max_uses) {
    return { coupon: null, finalPrice: basePrice, error: 'El cupón ha agotado su límite de usos', status: 400 }
  }

  let finalPrice = basePrice
  if (coupon.discount_type === 'percentage') {
    finalPrice = basePrice * (1 - coupon.discount_value / 100)
  } else if (coupon.discount_type === 'fixed') {
    finalPrice = basePrice - coupon.discount_value
  }
  finalPrice = Math.max(100, Math.round(finalPrice))

  return { coupon, finalPrice, error: null }
}
