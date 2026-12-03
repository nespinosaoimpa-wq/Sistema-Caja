import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'

/**
 * Escapes HTML special characters to prevent XSS in generated emails and printable HTML.
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Authenticates the incoming request via Supabase session cookies and loads the caller's profile.
 */
export async function getAuthenticatedContext() {
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()

  if (authError || !user) {
    return { error: 'No autenticado', status: 401 }
  }

  const supabaseAdmin = createAdminClient()
  const { data: profile, error: profileError } = await supabaseAdmin
    .from('profiles')
    .select('id, tenant_id, role, branch_id, email, full_name, is_active')
    .eq('id', user.id)
    .maybeSingle()

  if (profileError) {
    return { error: 'Error al verificar perfil', status: 500 }
  }

  return { user, profile, supabaseAdmin }
}

/**
 * Verifies tenant ownership and optionally role permissions for an authenticated caller.
 */
export function requireTenantAccess(profile, { tenantId, allowedRoles } = {}) {
  if (!profile?.tenant_id) {
    return { ok: false, error: 'Perfil sin comercio asociado', status: 403 }
  }
  if (tenantId && profile.tenant_id !== tenantId) {
    return { ok: false, error: 'Acceso denegado a este comercio', status: 403 }
  }
  if (allowedRoles && !allowedRoles.includes(profile.role)) {
    return { ok: false, error: 'No tenés permisos suficientes para esta acción', status: 403 }
  }
  return { ok: true }
}
