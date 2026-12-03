import { NextResponse } from 'next/server'
import { createMercadoPagoSubscription } from '@/app/api/billing/subscribe/route'

// Unified checkout endpoint delegating directly to canonical subscription creation.
export async function POST(req) {
  try {
    const body = await req.json()
    return await createMercadoPagoSubscription(req, body)
  } catch (error) {
    console.error('[checkout] Unexpected error:', error)
    return NextResponse.json({ error: 'Error interno al procesar el pago' }, { status: 500 })
  }
}
