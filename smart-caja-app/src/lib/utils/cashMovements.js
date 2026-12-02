const EXPENSE_META_REGEX = /^\[cat:([a-z0-9_-]+)\|pago:([a-z0-9_-]+)\]\s*/i

/**
 * Checks whether a Supabase/PostgREST error indicates missing columns in schema cache or database.
 */
export function isMissingSchemaColumnError(error, columns = ['category', 'payment_method']) {
  if (!error) return false
  const code = String(error.code || '').toUpperCase()
  const msg = String(error.message || '').toLowerCase()
  const isSchemaError =
    code === 'PGRST204' ||
    code === '42703' ||
    msg.includes('schema cache') ||
    msg.includes('does not exist')

  return isSchemaError && columns.some(col => msg.includes(col.toLowerCase()))
}

/**
 * Checks whether a Postgres error is caused by a NOT NULL constraint on shift_id.
 */
export function isShiftNotNullError(error) {
  if (!error) return false
  const code = String(error.code || '')
  const msg = String(error.message || '').toLowerCase()
  return (code === '23502' && msg.includes('shift_id')) || msg.includes('null value in column "shift_id"')
}

/**
 * Encodes expense category and payment method in the reason string for DBs without migration 014.
 */
export function encodeExpenseReason(reason, category = 'general', paymentMethod = 'cash') {
  const safeCat = category || 'general'
  const safePay = paymentMethod || 'cash'
  return `[cat:${safeCat}|pago:${safePay}] ${String(reason || '').trim()}`
}

/**
 * Normalizes a cash_movements row so category, payment_method, and clean reason work with or without migration 014.
 */
export function parseCashMovement(movement) {
  if (!movement) return movement
  const rawReason = String(movement.reason || '')
  const match = rawReason.match(EXPENSE_META_REGEX)

  const parsedCategory = movement.category || (match ? match[1] : null) || 'general'
  const parsedPaymentMethod = movement.payment_method || (match ? match[2] : null) || 'cash'
  const cleanReason = match ? rawReason.replace(EXPENSE_META_REGEX, '') : rawReason

  return {
    ...movement,
    reason: cleanReason,
    raw_reason: rawReason,
    category: parsedCategory,
    payment_method: parsedPaymentMethod,
  }
}

/**
 * Inserts an expense movement into cash_movements with graceful fallbacks when migration 014 is pending.
 */
export async function insertExpenseMovement(supabase, {
  tenantId,
  activeShiftId,
  amount,
  reason,
  category,
  paymentMethod,
  userId,
  createdAt,
}) {
  const baseFields = {
    tenant_id: tenantId,
    shift_id: paymentMethod === 'cash' ? activeShiftId : null,
    type: 'expense',
    amount,
    user_id: userId || null,
    ...(createdAt ? { created_at: createdAt } : {}),
  }

  const nativePayload = {
    ...baseFields,
    reason: String(reason || '').trim(),
    category,
    payment_method: paymentMethod,
  }

  let candidatePayload = nativePayload
  let { error } = await supabase.from('cash_movements').insert(candidatePayload)

  // Retry without optional columns if DB lacks migration 014 columns (category / payment_method)
  if (error && isMissingSchemaColumnError(error)) {
    candidatePayload = {
      ...baseFields,
      reason: encodeExpenseReason(reason, category, paymentMethod),
    }

    const fallbackRes = await supabase.from('cash_movements').insert(candidatePayload)
    error = fallbackRes.error
  }

  // Retry with activeShiftId if DB still enforces shift_id NOT NULL on card/transfer expenses
  if (error && isShiftNotNullError(error) && paymentMethod !== 'cash' && activeShiftId) {
    const retryShiftRes = await supabase
      .from('cash_movements')
      .insert({ ...candidatePayload, shift_id: activeShiftId })
    error = retryShiftRes.error
  }

  return { error }
}
