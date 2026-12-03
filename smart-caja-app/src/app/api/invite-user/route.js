import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'

export async function POST(request) {
  try {
    const { email, full_name, role, branch_id, password } = await request.json()
    if (!email || !full_name || !role) {
      return Response.json({ error: 'Faltan campos requeridos' }, { status: 400 })
    }
    const branchId = (role !== 'owner' && branch_id) ? branch_id : null

    // 1. Autenticar al usuario que invita
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) {
      return Response.json({ error: 'No autenticado' }, { status: 401 })
    }

    const supabaseAdmin = createAdminClient()

    // 2. Obtener el perfil del usuario que invita
    const { data: inviterProfile, error: profileError } = await supabaseAdmin
      .from('profiles')
      .select('tenant_id, role')
      .eq('id', user.id)
      .single()

    if (profileError || !inviterProfile) {
      return Response.json({ error: 'No se encontró el perfil del invitador' }, { status: 403 })
    }

    const inviterRole = inviterProfile.role
    if (inviterRole !== 'owner' && inviterRole !== 'admin') {
      return Response.json({ error: 'No tienes permisos para invitar colaboradores' }, { status: 403 })
    }

    const ALLOWED_ROLES = inviterRole === 'owner'
      ? ['owner', 'admin', 'cashier', 'mechanic']
      : ['cashier', 'mechanic']

    if (!ALLOWED_ROLES.includes(role)) {
      return Response.json({ error: 'Rol no permitido para tu nivel de acceso' }, { status: 403 })
    }

    const tenantId = inviterProfile.tenant_id
    const emailNormalized = email.trim().toLowerCase()

    // Verificar que la sucursal pertenezca al mismo comercio si se indicó
    if (branchId) {
      const { data: branchRow } = await supabaseAdmin
        .from('branches')
        .select('id')
        .eq('id', branchId)
        .eq('tenant_id', tenantId)
        .maybeSingle()

      if (!branchRow) {
        return Response.json({ error: 'Sucursal inválida para este comercio' }, { status: 400 })
      }
    }

    // Contraseña asignada: la que ingresó el dueño o aleatoria alfanumérica
    const assignedPassword = password && password.trim().length >= 6
      ? password.trim()
      : `Caja#${Math.random().toString(36).slice(-6)}${Math.floor(10 + Math.random() * 89)}`

    // A. Verificar si el usuario ya existe en la tabla profiles
    const { data: existingProfile } = await supabaseAdmin
      .from('profiles')
      .select('id, tenant_id, full_name, email, role')
      .eq('email', emailNormalized)
      .maybeSingle()

    if (existingProfile) {
      if (existingProfile.tenant_id !== tenantId) {
        return Response.json({
          error: 'Este correo electrónico ya pertenece a otro comercio en el sistema.'
        }, { status: 400 })
      }

      // Mismo comercio: impedir que un admin degrade/reseteé a un owner
      if (existingProfile.role === 'owner' && inviterRole !== 'owner') {
        return Response.json({ error: 'Solo el dueño puede modificar al dueño.' }, { status: 403 })
      }

      await supabaseAdmin
        .from('profiles')
        .update({
          full_name,
          role,
          is_active: true,
          branch_id: branchId
        })
        .eq('id', existingProfile.id)
        .eq('tenant_id', tenantId)

      await supabaseAdmin.auth.admin.updateUserById(existingProfile.id, {
        password: assignedPassword,
        email_confirm: true,
        user_metadata: { full_name, tenant_id: tenantId, role }
      })

      return Response.json({
        success: true,
        method: 'existing_member_updated',
        email: emailNormalized,
        password: assignedPassword,
        message: 'Colaborador actualizado con éxito. Ya puede iniciar sesión con la nueva contraseña.'
      })
    }

    // B. Crear el usuario directamente con contraseña activa y confirmada (sin sobrescribir usuarios externos)
    const { data: createdAuthUser, error: createAuthError } = await supabaseAdmin.auth.admin.createUser({
      email: emailNormalized,
      password: assignedPassword,
      email_confirm: true,
      user_metadata: { full_name, tenant_id: tenantId, role }
    })

    if (createAuthError) {
      if (createAuthError.message?.toLowerCase().includes('already') || createAuthError.message?.toLowerCase().includes('registered')) {
        return Response.json({
          error: 'Ese correo ya posee una cuenta registrada en autenticación. Pedile al usuario que use otro email.'
        }, { status: 400 })
      }
      return Response.json({ error: createAuthError.message }, { status: 400 })
    }

    const userId = createdAuthUser?.user?.id
    if (!userId) {
      return Response.json({ error: 'No se pudo obtener el usuario creado.' }, { status: 500 })
    }

    // C. Asegurar que el perfil exista en la tabla profiles
    const { error: profileInsertError } = await supabaseAdmin
      .from('profiles')
      .upsert({
        id: userId,
        tenant_id: tenantId,
        full_name,
        email: emailNormalized,
        role,
        branch_id: branchId,
        is_active: true
      })

    if (profileInsertError) {
      console.error('Error al insertar perfil del colaborador:', profileInsertError)
      return Response.json({ error: 'Usuario creado pero falló creación de perfil: ' + profileInsertError.message }, { status: 500 })
    }

    return Response.json({
      success: true,
      method: 'direct_created',
      email: emailNormalized,
      password: assignedPassword,
      message: `¡Colaborador ${full_name} creado con éxito!`
    })

  } catch (err) {
    console.error('Excepción en invite-user:', err)
    return Response.json({ error: err.message || 'Excepción interna' }, { status: 500 })
  }
}
