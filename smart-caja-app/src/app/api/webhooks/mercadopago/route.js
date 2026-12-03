import { POST as canonicalWebhookPost } from '@/app/api/billing/webhook/route'

/**
 * Legacy Mercado Pago webhook route kept for backwards compatibility.
 * Invokes the canonical /api/billing/webhook handler directly without HTTP self-forwarding.
 */
export async function POST(req) {
  return await canonicalWebhookPost(req)
}
