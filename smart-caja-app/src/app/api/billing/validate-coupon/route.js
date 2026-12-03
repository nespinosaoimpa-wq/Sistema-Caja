import { NextResponse } from 'next/server'
import { getAuthenticatedContext } from '@/lib/auth/serverAuth'
import { validateAndApplyCoupon } from '@/lib/billing/plans'

export async function POST(req) {
  try {
    const auth = await getAuthenticatedContext()
    if (auth.error) {
      return NextResponse.json({ error: auth.error }, { status: auth.status })
    }

    const { code } = await req.json()
    if (!code) {
      return NextResponse.json({ error: 'Código de cupón requerido' }, { status: 400 })
    }

    const res = await validateAndApplyCoupon(auth.supabaseAdmin, code, 60000)
    if (res.error) {
      return NextResponse.json({ valid: false, error: res.error }, { status: res.status || 400 })
    }

    const coupon = res.coupon
    return NextResponse.json({
      valid: true,
      coupon: {
        id: coupon.id,
        code: coupon.code,
        discount_type: coupon.discount_type,
        discount_value: coupon.discount_value,
        duration_months: coupon.duration_months
      }
    })
  } catch (error) {
    console.error('[validate-coupon] Error:', error)
    return NextResponse.json({ error: 'Error interno del servidor' }, { status: 500 })
  }
}
