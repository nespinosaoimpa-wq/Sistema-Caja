-- Migration 034: Security RLS hardening (anti privilege-escalation & cross-tenant trigger guards) + Schema Sync (028 & 030)

-- ============================================================
-- 1. DROP UNSAFE ANONYMOUS / PERMISSIVE INSERT POLICIES (002, 011)
-- Signup, onboarding and member invites run server-side via service_role.
-- ============================================================
DROP POLICY IF EXISTS "Allow insert tenant on signup" ON public.tenants;
DROP POLICY IF EXISTS "Allow insert category on signup" ON public.categories;
DROP POLICY IF EXISTS "Allow user to insert their own profile" ON public.profiles;

-- ============================================================
-- 2. PROTECT SENSITIVE PROFILE COLUMNS (role, tenant_id, id)
-- Prevents authenticated users from escalating their own role or switching tenants.
-- ============================================================
CREATE OR REPLACE FUNCTION public.fn_protect_profile_sensitive_columns()
RETURNS TRIGGER AS $$
DECLARE
  v_caller_role TEXT;
BEGIN
  IF auth.role() = 'service_role' OR current_user IN ('postgres', 'supabase_admin', 'service_role') THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'No está permitido modificar id o tenant_id de un perfil' USING ERRCODE = '42501';
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role THEN
    SELECT role INTO v_caller_role FROM public.profiles WHERE id = auth.uid();
    IF v_caller_role NOT IN ('owner', 'admin') OR OLD.id = auth.uid() THEN
      RAISE EXCEPTION 'No tenés permisos para cambiar roles de usuario' USING ERRCODE = '42501';
    END IF;
    IF (NEW.role = 'owner' OR OLD.role = 'owner') AND v_caller_role <> 'owner' THEN
      RAISE EXCEPTION 'Solo el dueño puede asignar o modificar el rol de dueño' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS trg_protect_profile_sensitive_columns ON public.profiles;
CREATE TRIGGER trg_protect_profile_sensitive_columns
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_protect_profile_sensitive_columns();

-- ============================================================
-- 3. PROTECT TENANT BILLING / SUBSCRIPTION COLUMNS
-- Prevents browser clients from self-activating plans or extending trials directly.
-- ============================================================
CREATE OR REPLACE FUNCTION public.fn_protect_tenant_billing_columns()
RETURNS TRIGGER AS $$
BEGIN
  IF auth.role() = 'service_role' OR current_user IN ('postgres', 'supabase_admin', 'service_role') THEN
    RETURN NEW;
  END IF;

  IF NEW.subscription_status IS DISTINCT FROM OLD.subscription_status
     OR NEW.subscription_plan IS DISTINCT FROM OLD.subscription_plan
     OR NEW.trial_ends_at IS DISTINCT FROM OLD.trial_ends_at
     OR NEW.trial_extended IS DISTINCT FROM OLD.trial_extended
     OR NEW.mercadopago_subscription_id IS DISTINCT FROM OLD.mercadopago_subscription_id
     OR NEW.referred_by_id IS DISTINCT FROM OLD.referred_by_id
     OR NEW.applied_coupon_id IS DISTINCT FROM OLD.applied_coupon_id THEN
    RAISE EXCEPTION 'Los datos de suscripción, plan y billing solo pueden actualizarse desde el servidor' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS trg_protect_tenant_billing_columns ON public.tenants;
CREATE TRIGGER trg_protect_tenant_billing_columns
  BEFORE UPDATE ON public.tenants
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_protect_tenant_billing_columns();

-- ============================================================
-- 4. TENANT-SCOPE SECURITY DEFINER TRIGGERS (Stock & Workshop Boxes)
-- Ensures triggers filter by AND tenant_id = NEW.tenant_id.
-- ============================================================
CREATE OR REPLACE FUNCTION public.fn_deduct_stock_on_sale()
RETURNS TRIGGER AS $$
DECLARE
  v_current_stock DECIMAL(12,3);
  v_control_stock BOOLEAN;
BEGIN
  IF NEW.product_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT stock_quantity, control_stock INTO v_current_stock, v_control_stock
  FROM public.products
  WHERE id = NEW.product_id AND tenant_id = NEW.tenant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'El producto % no pertenece al comercio activo', NEW.product_id USING ERRCODE = '42501';
  END IF;

  IF v_control_stock = FALSE THEN
    RETURN NEW;
  END IF;

  UPDATE public.products
  SET stock_quantity = stock_quantity - NEW.quantity,
      last_sold_at = NOW()
  WHERE id = NEW.product_id AND tenant_id = NEW.tenant_id;

  IF NEW.variant_id IS NOT NULL THEN
    UPDATE public.product_variants
    SET stock_quantity = stock_quantity - NEW.quantity
    WHERE id = NEW.variant_id AND tenant_id = NEW.tenant_id;
  END IF;

  INSERT INTO public.stock_movements (
    tenant_id, product_id, type, quantity_change, stock_before, stock_after, reference_id, reference_type
  ) VALUES (
    NEW.tenant_id, NEW.product_id, 'sale', -NEW.quantity, v_current_stock, v_current_stock - NEW.quantity, NEW.sale_id, 'sale'
  );

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.fn_restore_stock_on_cancel()
RETURNS TRIGGER AS $$
DECLARE
  item RECORD;
  v_current_stock DECIMAL(12,3);
  v_control_stock BOOLEAN;
BEGIN
  IF NEW.status = 'cancelled' AND OLD.status != 'cancelled' THEN
    FOR item IN
      SELECT * FROM public.sale_items
      WHERE sale_id = NEW.id AND tenant_id = NEW.tenant_id
    LOOP
      IF item.product_id IS NULL THEN
        CONTINUE;
      END IF;

      SELECT stock_quantity, control_stock INTO v_current_stock, v_control_stock
      FROM public.products
      WHERE id = item.product_id AND tenant_id = NEW.tenant_id;

      IF NOT FOUND OR v_control_stock = FALSE THEN
        CONTINUE;
      END IF;

      UPDATE public.products
      SET stock_quantity = stock_quantity + item.quantity
      WHERE id = item.product_id AND tenant_id = NEW.tenant_id;

      IF item.variant_id IS NOT NULL THEN
        UPDATE public.product_variants
        SET stock_quantity = stock_quantity + item.quantity
        WHERE id = item.variant_id AND tenant_id = NEW.tenant_id;
      END IF;

      INSERT INTO public.stock_movements (
        tenant_id, product_id, type, quantity_change, stock_before, stock_after, reference_id, reference_type
      ) VALUES (
        NEW.tenant_id, item.product_id, 'return', item.quantity, v_current_stock, v_current_stock + item.quantity, NEW.id, 'sale_cancelled'
      );
    END LOOP;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.fn_release_box_on_status_change()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.status = 'Finalizado' AND OLD.status != 'Finalizado' THEN
    NEW.completed_at := NOW();
    IF NEW.box_id IS NOT NULL THEN
      UPDATE public.boxes
      SET status = 'Libre', assigned_mechanic_id = NULL
      WHERE id = NEW.box_id AND tenant_id = NEW.tenant_id;
    END IF;
  END IF;

  IF NEW.status = 'En Box' AND OLD.status != 'En Box' THEN
    NEW.started_at := NOW();
    IF NEW.box_id IS NOT NULL THEN
      UPDATE public.boxes
      SET status = 'Ocupado', assigned_mechanic_id = NEW.assigned_mechanic_id
      WHERE id = NEW.box_id AND tenant_id = NEW.tenant_id;
    END IF;
  END IF;

  IF NEW.status = 'Cancelado' AND OLD.status != 'Cancelado' THEN
    IF NEW.box_id IS NOT NULL THEN
      UPDATE public.boxes
      SET status = 'Libre', assigned_mechanic_id = NULL
      WHERE id = NEW.box_id AND tenant_id = NEW.tenant_id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DO $$
BEGIN
  IF to_regclass('public.work_orders') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_release_box_status ON public.work_orders;
    CREATE TRIGGER trg_release_box_status
      BEFORE UPDATE ON public.work_orders
      FOR EACH ROW
      EXECUTE FUNCTION public.fn_release_box_on_status_change();
  END IF;
END $$;

-- ============================================================
-- 5. SCHEMA SYNC (Idempotent columns from migrations 028 & 030)
-- ============================================================
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS ecommerce_hours JSONB DEFAULT '{"enabled": false, "days": {"monday": {"from": "09:00", "to": "18:00", "closed": false}, "tuesday": {"from": "09:00", "to": "18:00", "closed": false}, "wednesday": {"from": "09:00", "to": "18:00", "closed": false}, "thursday": {"from": "09:00", "to": "18:00", "closed": false}, "friday": {"from": "09:00", "to": "18:00", "closed": false}, "saturday": {"from": "09:00", "to": "14:00", "closed": false}, "sunday": {"from": "09:00", "to": "18:00", "closed": true}}}'::jsonb;

ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS ecommerce_show_out_of_stock BOOLEAN DEFAULT true;
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS tiendanube_store_id TEXT;
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS tiendanube_access_token TEXT;
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS tiendanube_last_sync TIMESTAMPTZ;

ALTER TABLE public.products ADD COLUMN IF NOT EXISTS tiendanube_id TEXT;
ALTER TABLE public.product_variants ADD COLUMN IF NOT EXISTS tiendanube_id TEXT;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS offer_price DECIMAL(12,2) DEFAULT NULL;
ALTER TABLE public.product_variants ADD COLUMN IF NOT EXISTS offer_price DECIMAL(12,2) DEFAULT NULL;

-- Reload PostgREST schema cache
NOTIFY pgrst, 'reload schema';
