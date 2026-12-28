-- ============================================================================
-- Tricount++ / Budget Collaboratif PWA — Schéma Supabase Idempotent
-- ============================================================================
-- Ce script est 100 % idempotent : vous pouvez l'exécuter plusieurs fois dans
-- l'éditeur SQL de Supabase sans erreur ni perte de données.
-- La table legacy `public.paris_expenses` (si elle existe déjà) n'est PAS
-- modifiée ni supprimée afin de préserver toutes vos données existantes.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. TABLES PRINCIPALES (montants stockés en centimes entiers BIGINT)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT,
  display_name TEXT NOT NULL DEFAULT '',
  avatar_color TEXT NOT NULL DEFAULT '#6ea8fe',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '',
  base_currency TEXT NOT NULL DEFAULT 'CHF' CHECK (base_currency ~ '^[A-Z]{3}$'),
  global_budget_cents BIGINT NOT NULL DEFAULT 0 CHECK (global_budget_cents >= 0),
  invite_code TEXT NOT NULL UNIQUE DEFAULT UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 8)),
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Migration idempotente si la table groups existait déjà sans global_budget_cents
ALTER TABLE public.groups
  ADD COLUMN IF NOT EXISTS global_budget_cents BIGINT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.group_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  display_name TEXT NOT NULL CHECK (char_length(trim(display_name)) BETWEEN 1 AND 60),
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member', 'viewer')),
  color TEXT NOT NULL DEFAULT '#6ea8fe',
  initial_grant_cents BIGINT NOT NULL DEFAULT 0 CHECK (initial_grant_cents >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Unicité : un utilisateur connecté ne peut avoir qu'une seule ligne par groupe
CREATE UNIQUE INDEX IF NOT EXISTS idx_group_members_unique_user
  ON public.group_members (group_id, user_id)
  WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_group_members_group_id ON public.group_members (group_id);
CREATE INDEX IF NOT EXISTS idx_group_members_user_id ON public.group_members (user_id);

CREATE TABLE IF NOT EXISTS public.categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  label TEXT NOT NULL CHECK (char_length(trim(label)) BETWEEN 1 AND 60),
  short_label TEXT NOT NULL CHECK (char_length(trim(short_label)) BETWEEN 1 AND 24),
  color TEXT NOT NULL DEFAULT '#6ea8fe',
  budget_cents BIGINT NOT NULL DEFAULT 0 CHECK (budget_cents >= 0),
  alert_threshold_pct INTEGER NOT NULL DEFAULT 80 CHECK (alert_threshold_pct BETWEEN 10 AND 100),
  hint TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (group_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_categories_group_id ON public.categories (group_id);

CREATE TABLE IF NOT EXISTS public.recurring_expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 120),
  category_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
  payer_member_id UUID NOT NULL REFERENCES public.group_members(id) ON DELETE RESTRICT,
  amount_orig_cents BIGINT NOT NULL CHECK (amount_orig_cents > 0),
  orig_currency TEXT NOT NULL CHECK (orig_currency ~ '^[A-Z]{3}$'),
  fx_rate NUMERIC(14, 6) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  split_mode TEXT NOT NULL DEFAULT 'equal' CHECK (split_mode IN ('equal', 'exact', 'percentage', 'weights', 'single')),
  split_config JSONB NOT NULL DEFAULT '[]'::JSONB,
  frequency TEXT NOT NULL CHECK (frequency IN ('weekly', 'monthly', 'yearly')),
  next_due_date DATE NOT NULL,
  end_date DATE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT NOT NULL DEFAULT '',
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_recurring_group_id ON public.recurring_expenses (group_id);

CREATE TABLE IF NOT EXISTS public.expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 120),
  category_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
  payer_member_id UUID NOT NULL REFERENCES public.group_members(id) ON DELETE RESTRICT,
  expense_date DATE NOT NULL,
  amount_orig_cents BIGINT NOT NULL CHECK (amount_orig_cents > 0),
  orig_currency TEXT NOT NULL CHECK (orig_currency ~ '^[A-Z]{3}$'),
  fx_rate NUMERIC(14, 6) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  amount_group_cents BIGINT NOT NULL CHECK (amount_group_cents > 0),
  split_mode TEXT NOT NULL DEFAULT 'equal' CHECK (split_mode IN ('equal', 'exact', 'percentage', 'weights', 'single')),
  color TEXT,
  notes TEXT NOT NULL DEFAULT '',
  receipt_path TEXT,
  recurring_id UUID REFERENCES public.recurring_expenses(id) ON DELETE SET NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Migration idempotente si la table expenses existait déjà sans color
ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS color TEXT;

CREATE INDEX IF NOT EXISTS idx_expenses_group_date ON public.expenses (group_id, expense_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_expenses_category ON public.expenses (category_id);
CREATE INDEX IF NOT EXISTS idx_expenses_payer ON public.expenses (payer_member_id);

CREATE TABLE IF NOT EXISTS public.expense_splits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  expense_id UUID NOT NULL REFERENCES public.expenses(id) ON DELETE CASCADE,
  member_id UUID NOT NULL REFERENCES public.group_members(id) ON DELETE RESTRICT,
  share_cents BIGINT NOT NULL CHECK (share_cents >= 0),
  split_value NUMERIC(12, 4) NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (expense_id, member_id)
);

CREATE INDEX IF NOT EXISTS idx_expense_splits_group_id ON public.expense_splits (group_id);
CREATE INDEX IF NOT EXISTS idx_expense_splits_expense_id ON public.expense_splits (expense_id);
CREATE INDEX IF NOT EXISTS idx_expense_splits_member_id ON public.expense_splits (member_id);

CREATE TABLE IF NOT EXISTS public.settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  from_member_id UUID NOT NULL REFERENCES public.group_members(id) ON DELETE RESTRICT,
  to_member_id UUID NOT NULL REFERENCES public.group_members(id) ON DELETE RESTRICT,
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  settlement_date DATE NOT NULL DEFAULT CURRENT_DATE,
  note TEXT NOT NULL DEFAULT '',
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (from_member_id <> to_member_id)
);

CREATE INDEX IF NOT EXISTS idx_settlements_group_date ON public.settlements (group_id, settlement_date DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL DEFAULT '',
  entity_type TEXT NOT NULL CHECK (entity_type IN ('group', 'member', 'category', 'expense', 'settlement', 'recurring')),
  entity_id UUID,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'join', 'role_change', 'import')),
  summary TEXT NOT NULL DEFAULT '',
  before_data JSONB,
  after_data JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_group_created ON public.audit_logs (group_id, created_at DESC);

-- Plafond automatique du journal d'audit (15 entrées max par groupe) pour préserver le quota 500 Mo
CREATE OR REPLACE FUNCTION public.trim_audit_logs_per_group()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.audit_logs
  WHERE id IN (
    SELECT id
    FROM public.audit_logs
    WHERE group_id = NEW.group_id
    ORDER BY created_at DESC
    OFFSET 15
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_trim_audit_logs ON public.audit_logs;
CREATE TRIGGER trg_trim_audit_logs
  AFTER INSERT ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.trim_audit_logs_per_group();

-- ----------------------------------------------------------------------------
-- 2. TRIGGERS UTILITAIRES (updated_at & création automatique de profil)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_groups_updated_at ON public.groups;
CREATE TRIGGER trg_groups_updated_at
  BEFORE UPDATE ON public.groups
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_group_members_updated_at ON public.group_members;
CREATE TRIGGER trg_group_members_updated_at
  BEFORE UPDATE ON public.group_members
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_categories_updated_at ON public.categories;
CREATE TRIGGER trg_categories_updated_at
  BEFORE UPDATE ON public.categories
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_recurring_updated_at ON public.recurring_expenses;
CREATE TRIGGER trg_recurring_updated_at
  BEFORE UPDATE ON public.recurring_expenses
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_expenses_updated_at ON public.expenses;
CREATE TRIGGER trg_expenses_updated_at
  BEFORE UPDATE ON public.expenses
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Création automatique du profil lors d'une inscription Supabase Auth
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name TEXT;
BEGIN
  v_name := COALESCE(
    NULLIF(TRIM(NEW.raw_user_meta_data->>'display_name'), ''),
    NULLIF(SPLIT_PART(COALESCE(NEW.email, ''), '@', 1), ''),
    'Membre'
  );
  INSERT INTO public.profiles (id, email, display_name)
  VALUES (NEW.id, NEW.email, v_name)
  ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email,
        display_name = CASE
          WHEN public.profiles.display_name = '' THEN EXCLUDED.display_name
          ELSE public.profiles.display_name
        END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Backfill idempotent des profils pour les utilisateurs déjà existants
INSERT INTO public.profiles (id, email, display_name)
SELECT
  u.id,
  u.email,
  COALESCE(
    NULLIF(TRIM(u.raw_user_meta_data->>'display_name'), ''),
    NULLIF(SPLIT_PART(COALESCE(u.email, ''), '@', 1), ''),
    'Membre'
  )
FROM auth.users u
ON CONFLICT (id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 3. FONCTIONS HELPER SECURITY DEFINER (zéro récursion RLS)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.is_group_member(p_group_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.group_members gm
    WHERE gm.group_id = p_group_id
      AND gm.user_id = auth.uid()
      AND gm.is_active = TRUE
  );
$$;

CREATE OR REPLACE FUNCTION public.has_group_role(p_group_id UUID, p_roles TEXT[])
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.group_members gm
    WHERE gm.group_id = p_group_id
      AND gm.user_id = auth.uid()
      AND gm.is_active = TRUE
      AND gm.role = ANY(p_roles)
  );
$$;

CREATE OR REPLACE FUNCTION public.get_actor_display_name(p_group_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT gm.display_name FROM public.group_members gm WHERE gm.group_id = p_group_id AND gm.user_id = auth.uid() LIMIT 1),
    (SELECT p.display_name FROM public.profiles p WHERE p.id = auth.uid() LIMIT 1),
    'Membre'
  );
$$;

-- ----------------------------------------------------------------------------
-- 4. FONCTIONS RPC ATOMIQUES & SÉCURISÉES
-- ----------------------------------------------------------------------------

-- 4.1 Création d'un groupe avec admin + catégories par défaut
CREATE OR REPLACE FUNCTION public.create_group_with_defaults(
  p_name TEXT,
  p_description TEXT DEFAULT '',
  p_base_currency TEXT DEFAULT 'CHF',
  p_creator_name TEXT DEFAULT NULL,
  p_preset TEXT DEFAULT 'standard'
)
RETURNS public.groups
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_group public.groups;
  v_display TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED: Vous devez être connecté.';
  END IF;

  v_display := COALESCE(
    NULLIF(TRIM(p_creator_name), ''),
    (SELECT NULLIF(TRIM(display_name), '') FROM public.profiles WHERE id = v_uid),
    'Admin'
  );

  INSERT INTO public.groups (name, description, base_currency, global_budget_cents, created_by)
  VALUES (
    TRIM(p_name),
    COALESCE(TRIM(p_description), ''),
    UPPER(TRIM(p_base_currency)),
    CASE WHEN p_preset = 'paris2027' THEN 1039800 ELSE 190000 END,
    v_uid
  )
  RETURNING * INTO v_group;

  INSERT INTO public.group_members (group_id, user_id, display_name, role, color, initial_grant_cents)
  VALUES (
    v_group.id,
    v_uid,
    v_display,
    'admin',
    '#6ea8fe',
    CASE WHEN p_preset = 'paris2027' THEN 470000 ELSE 0 END
  );

  IF p_preset = 'paris2027' THEN
    INSERT INTO public.group_members (group_id, user_id, display_name, role, color, initial_grant_cents)
    VALUES (v_group.id, NULL, 'Jade', 'member', '#f472b6', 470000);

    INSERT INTO public.categories (group_id, slug, label, short_label, color, budget_cents, alert_threshold_pct, hint, sort_order) VALUES
      (v_group.id, 'logement', 'Logement (Rue de Chabrol)', 'Logement', '#6ea8fe', 558000, 85, '103 jours • 2''790 CHF / pers.', 1),
      (v_group.id, 'nourriture', 'Nourriture & courses', 'Courses', '#34d399', 195000, 80, '~66 CHF / pers. / sem.', 2),
      (v_group.id, 'sorties', 'Bars, concerts, ciné & sorties', 'Sorties', '#fbbf24', 125000, 80, '~42.50 CHF / pers. / sem.', 3),
      (v_group.id, 'navigo', 'Métro / RER (Navigo)', 'Navigo', '#fb7185', 62600, 85, '~674 € (3× Mois + Avril + unités)', 4),
      (v_group.id, 'train', 'Train Lausanne–Paris A/R', 'Train A/R', '#a78bfa', 39200, 85, '~420 € + 2 Cartes Avantage Jeune', 5),
      (v_group.id, 'divers', 'Divers & imprévus', 'Imprévus', '#38bdf8', 60000, 80, '300 CHF / pers. de sécurité', 6);
  ELSE
    INSERT INTO public.categories (group_id, slug, label, short_label, color, budget_cents, alert_threshold_pct, hint, sort_order) VALUES
      (v_group.id, 'logement', 'Logement', 'Logement', '#6ea8fe', 100000, 80, 'Loyer, Airbnb, hôtel', 1),
      (v_group.id, 'nourriture', 'Courses & restos', 'Courses', '#34d399', 40000, 80, 'Supermarchés, repas', 2),
      (v_group.id, 'transport', 'Transports', 'Transport', '#fb7185', 15000, 80, 'Train, métro, essence', 3),
      (v_group.id, 'sorties', 'Sorties', 'Sorties', '#fbbf24', 20000, 80, 'Bars, concerts, ciné', 4),
      (v_group.id, 'divers', 'Divers', 'Divers', '#a78bfa', 15000, 80, 'Imprévus partagés', 5);
  END IF;

  INSERT INTO public.audit_logs (group_id, actor_user_id, actor_name, entity_type, entity_id, action, summary, after_data)
  VALUES (
    v_group.id,
    v_uid,
    v_display,
    'group',
    v_group.id,
    'create',
    'Groupe "' || v_group.name || '" créé',
    to_jsonb(v_group)
  );

  RETURN v_group;
END;
$$;

-- 4.2 Rejoindre un groupe via son code d'invitation
CREATE OR REPLACE FUNCTION public.join_group_by_code(
  p_invite_code TEXT,
  p_display_name TEXT DEFAULT NULL,
  p_claim_member_id UUID DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_group public.groups;
  v_existing UUID;
  v_display TEXT;
  v_palette TEXT[] := ARRAY['#f472b6', '#34d399', '#fbbf24', '#a78bfa', '#38bdf8', '#fb7185', '#f97316', '#2dd4bf'];
  v_count INTEGER;
  v_color TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED: Vous devez être connecté.';
  END IF;

  SELECT * INTO v_group
  FROM public.groups
  WHERE UPPER(invite_code) = UPPER(TRIM(p_invite_code));

  IF v_group.id IS NULL THEN
    RAISE EXCEPTION 'INVITE_NOT_FOUND: Code d''invitation invalide ou expiré.';
  END IF;

  SELECT id INTO v_existing
  FROM public.group_members
  WHERE group_id = v_group.id AND user_id = v_uid;

  IF v_existing IS NOT NULL THEN
    UPDATE public.group_members SET is_active = TRUE WHERE id = v_existing;
    RETURN v_group.id;
  END IF;

  v_display := COALESCE(
    NULLIF(TRIM(p_display_name), ''),
    (SELECT NULLIF(TRIM(display_name), '') FROM public.profiles WHERE id = v_uid),
    'Membre'
  );

  -- Si un membre virtuel (sans user_id) est spécifié ou porte exactement le même prénom, on le lie
  IF p_claim_member_id IS NOT NULL THEN
    UPDATE public.group_members
    SET user_id = v_uid,
        display_name = v_display,
        is_active = TRUE
    WHERE id = p_claim_member_id
      AND group_id = v_group.id
      AND user_id IS NULL
    RETURNING id INTO v_existing;
  END IF;

  IF v_existing IS NULL THEN
    UPDATE public.group_members
    SET user_id = v_uid,
        is_active = TRUE
    WHERE id = (
      SELECT id FROM public.group_members
      WHERE group_id = v_group.id
        AND user_id IS NULL
        AND LOWER(TRIM(display_name)) = LOWER(TRIM(v_display))
      ORDER BY joined_at ASC
      LIMIT 1
    )
    RETURNING id INTO v_existing;
  END IF;

  IF v_existing IS NULL THEN
    SELECT COUNT(*) INTO v_count FROM public.group_members WHERE group_id = v_group.id;
    v_color := v_palette[(v_count % array_length(v_palette, 1)) + 1];

    INSERT INTO public.group_members (group_id, user_id, display_name, role, color)
    VALUES (v_group.id, v_uid, v_display, 'member', v_color)
    RETURNING id INTO v_existing;
  END IF;

  INSERT INTO public.audit_logs (group_id, actor_user_id, actor_name, entity_type, entity_id, action, summary, after_data)
  VALUES (
    v_group.id,
    v_uid,
    v_display,
    'member',
    v_existing,
    'join',
    v_display || ' a rejoint le groupe',
    jsonb_build_object('member_id', v_existing, 'display_name', v_display)
  );

  RETURN v_group.id;
END;
$$;

-- 4.3 Rotation du code d'invitation (admin uniquement)
CREATE OR REPLACE FUNCTION public.rotate_invite_code(p_group_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_new_code TEXT;
BEGIN
  IF NOT public.has_group_role(p_group_id, ARRAY['admin']) THEN
    RAISE EXCEPTION 'FORBIDDEN: Réservé aux administrateurs du groupe.';
  END IF;

  v_new_code := UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 8));

  UPDATE public.groups
  SET invite_code = v_new_code,
      version = version + 1
  WHERE id = p_group_id;

  INSERT INTO public.audit_logs (group_id, actor_user_id, actor_name, entity_type, entity_id, action, summary)
  VALUES (
    p_group_id,
    auth.uid(),
    public.get_actor_display_name(p_group_id),
    'group',
    p_group_id,
    'update',
    'Code d''invitation régénéré'
  );

  RETURN v_new_code;
END;
$$;

-- 4.3b Mise à jour du budget général du groupe (admin ou membre)
CREATE OR REPLACE FUNCTION public.update_group_global_budget(
  p_group_id UUID,
  p_global_budget_cents BIGINT
)
RETURNS public.groups
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_group public.groups;
BEGIN
  IF NOT public.has_group_role(p_group_id, ARRAY['admin', 'member']) THEN
    RAISE EXCEPTION 'FORBIDDEN: Droits insuffisants pour modifier le budget général.';
  END IF;

  IF p_global_budget_cents < 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT: Le budget général ne peut pas être négatif.';
  END IF;

  UPDATE public.groups
  SET global_budget_cents = p_global_budget_cents,
      version = version + 1
  WHERE id = p_group_id
  RETURNING * INTO v_group;

  INSERT INTO public.audit_logs (group_id, actor_user_id, actor_name, entity_type, entity_id, action, summary, after_data)
  VALUES (
    p_group_id,
    auth.uid(),
    public.get_actor_display_name(p_group_id),
    'group',
    p_group_id,
    'update',
    'Budget général mis à jour',
    jsonb_build_object('global_budget_cents', p_global_budget_cents)
  );

  RETURN v_group;
END;
$$;

-- 4.4 Upsert atomique d'une dépense + ses splits avec contrôle de version optimiste + audit
DROP FUNCTION IF EXISTS public.upsert_expense_with_splits(UUID, UUID, INTEGER, TEXT, UUID, UUID, DATE, BIGINT, TEXT, NUMERIC, BIGINT, TEXT, TEXT, TEXT, BOOLEAN, UUID, JSONB);

CREATE OR REPLACE FUNCTION public.upsert_expense_with_splits(
  p_group_id UUID,
  p_expense_id UUID DEFAULT NULL,
  p_expected_version INTEGER DEFAULT NULL,
  p_title TEXT DEFAULT '',
  p_category_id UUID DEFAULT NULL,
  p_payer_member_id UUID DEFAULT NULL,
  p_expense_date DATE DEFAULT CURRENT_DATE,
  p_amount_orig_cents BIGINT DEFAULT 0,
  p_orig_currency TEXT DEFAULT 'CHF',
  p_fx_rate NUMERIC DEFAULT 1,
  p_amount_group_cents BIGINT DEFAULT 0,
  p_split_mode TEXT DEFAULT 'equal',
  p_notes TEXT DEFAULT '',
  p_receipt_path TEXT DEFAULT NULL,
  p_clear_receipt BOOLEAN DEFAULT FALSE,
  p_recurring_id UUID DEFAULT NULL,
  p_splits JSONB DEFAULT '[]'::JSONB,
  p_color TEXT DEFAULT NULL
)
RETURNS public.expenses
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_existing public.expenses;
  v_result public.expenses;
  v_splits_sum BIGINT;
  v_splits_count INTEGER;
  v_actor TEXT;
  v_before JSONB;
  v_item JSONB;
  v_member_valid BOOLEAN;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED: Vous devez être connecté.';
  END IF;

  IF NOT public.has_group_role(p_group_id, ARRAY['admin', 'member']) THEN
    RAISE EXCEPTION 'FORBIDDEN: Votre rôle (lecture seule) ne permet pas d''ajouter ou modifier des dépenses.';
  END IF;

  IF p_amount_orig_cents <= 0 OR p_amount_group_cents <= 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT: Le montant doit être strictement positif.';
  END IF;

  IF jsonb_typeof(p_splits) <> 'array' OR jsonb_array_length(p_splits) = 0 THEN
    RAISE EXCEPTION 'INVALID_SPLITS: Au moins un participant est requis.';
  END IF;

  -- Vérifier que le payeur appartient bien au groupe
  SELECT EXISTS (
    SELECT 1 FROM public.group_members WHERE id = p_payer_member_id AND group_id = p_group_id
  ) INTO v_member_valid;

  IF NOT v_member_valid THEN
    RAISE EXCEPTION 'INVALID_PAYER: Le payeur ne fait pas partie de ce groupe.';
  END IF;

  -- Vérifier l'invariant en centimes côté serveur : somme des parts == montant total
  SELECT COALESCE(SUM((elem->>'share_cents')::BIGINT), 0), COUNT(*)
  INTO v_splits_sum, v_splits_count
  FROM jsonb_array_elements(p_splits) AS elem;

  IF v_splits_sum <> p_amount_group_cents THEN
    RAISE EXCEPTION 'SPLIT_SUM_MISMATCH: La somme des parts (% centimes) ne correspond pas au total (% centimes).',
      v_splits_sum, p_amount_group_cents;
  END IF;

  v_actor := public.get_actor_display_name(p_group_id);

  IF p_expense_id IS NULL THEN
    INSERT INTO public.expenses (
      group_id, title, category_id, payer_member_id, expense_date,
      amount_orig_cents, orig_currency, fx_rate, amount_group_cents,
      split_mode, color, notes, receipt_path, recurring_id, version, created_by, updated_by
    )
    VALUES (
      p_group_id, TRIM(p_title), p_category_id, p_payer_member_id, p_expense_date,
      p_amount_orig_cents, UPPER(TRIM(p_orig_currency)), p_fx_rate, p_amount_group_cents,
      p_split_mode, NULLIF(TRIM(COALESCE(p_color, '')), ''), COALESCE(TRIM(p_notes), ''), p_receipt_path, p_recurring_id, 1, v_uid, v_uid
    )
    RETURNING * INTO v_result;
  ELSE
    SELECT * INTO v_existing
    FROM public.expenses
    WHERE id = p_expense_id AND group_id = p_group_id
    FOR UPDATE;

    IF v_existing.id IS NULL THEN
      RAISE EXCEPTION 'NOT_FOUND: Cette dépense a déjà été supprimée.';
    END IF;

    IF p_expected_version IS NOT NULL AND v_existing.version <> p_expected_version THEN
      RAISE EXCEPTION 'CONFLICT_VERSION: Cette dépense a été modifiée entre-temps (v% sur le serveur vs v% locale). Rechargez avant de réessayer.',
        v_existing.version, p_expected_version;
    END IF;

    v_before := jsonb_build_object(
      'expense', to_jsonb(v_existing),
      'splits', COALESCE((SELECT jsonb_agg(to_jsonb(s)) FROM public.expense_splits s WHERE s.expense_id = v_existing.id), '[]'::JSONB)
    );

    UPDATE public.expenses
    SET title = TRIM(p_title),
        category_id = p_category_id,
        payer_member_id = p_payer_member_id,
        expense_date = p_expense_date,
        amount_orig_cents = p_amount_orig_cents,
        orig_currency = UPPER(TRIM(p_orig_currency)),
        fx_rate = p_fx_rate,
        amount_group_cents = p_amount_group_cents,
        split_mode = p_split_mode,
        color = NULLIF(TRIM(COALESCE(p_color, '')), ''),
        notes = COALESCE(TRIM(p_notes), ''),
        receipt_path = CASE
          WHEN p_clear_receipt THEN NULL
          WHEN p_receipt_path IS NOT NULL THEN p_receipt_path
          ELSE receipt_path
        END,
        version = v_existing.version + 1,
        updated_by = v_uid
    WHERE id = p_expense_id AND group_id = p_group_id
    RETURNING * INTO v_result;

    DELETE FROM public.expense_splits WHERE expense_id = v_result.id;
  END IF;

  -- Insertion des nouvelles parts (vérifie aussi l'appartenance au groupe)
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_splits)
  LOOP
    SELECT EXISTS (
      SELECT 1 FROM public.group_members
      WHERE id = (v_item->>'member_id')::UUID AND group_id = p_group_id
    ) INTO v_member_valid;

    IF NOT v_member_valid THEN
      RAISE EXCEPTION 'INVALID_SPLIT_MEMBER: Participant hors du groupe.';
    END IF;

    INSERT INTO public.expense_splits (group_id, expense_id, member_id, share_cents, split_value)
    VALUES (
      p_group_id,
      v_result.id,
      (v_item->>'member_id')::UUID,
      (v_item->>'share_cents')::BIGINT,
      COALESCE((v_item->>'split_value')::NUMERIC, 1)
    );
  END LOOP;

  INSERT INTO public.audit_logs (
    group_id, actor_user_id, actor_name, entity_type, entity_id, action, summary, before_data, after_data
  )
  VALUES (
    p_group_id,
    v_uid,
    v_actor,
    'expense',
    v_result.id,
    CASE WHEN p_expense_id IS NULL THEN 'create' ELSE 'update' END,
    CASE WHEN p_expense_id IS NULL
      THEN 'Ajout dépense "' || v_result.title || '"'
      ELSE 'Modification dépense "' || v_result.title || '" (v' || v_result.version || ')'
    END,
    v_before,
    jsonb_build_object('expense', to_jsonb(v_result), 'splits', p_splits)
  );

  RETURN v_result;
END;
$$;

-- 4.5 Suppression atomique d'une dépense avec journalisation
CREATE OR REPLACE FUNCTION public.delete_expense_with_audit(
  p_expense_id UUID,
  p_expected_version INTEGER DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing public.expenses;
  v_splits JSONB;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED: Vous devez être connecté.';
  END IF;

  SELECT * INTO v_existing FROM public.expenses WHERE id = p_expense_id FOR UPDATE;
  IF v_existing.id IS NULL THEN
    RETURN FALSE;
  END IF;

  IF NOT public.has_group_role(v_existing.group_id, ARRAY['admin', 'member']) THEN
    RAISE EXCEPTION 'FORBIDDEN: Droits insuffisants pour supprimer une dépense.';
  END IF;

  IF p_expected_version IS NOT NULL AND v_existing.version <> p_expected_version THEN
    RAISE EXCEPTION 'CONFLICT_VERSION: Cette dépense a été modifiée entre-temps. Rechargez avant de la supprimer.';
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(s)), '[]'::JSONB) INTO v_splits
  FROM public.expense_splits s WHERE s.expense_id = v_existing.id;

  INSERT INTO public.audit_logs (
    group_id, actor_user_id, actor_name, entity_type, entity_id, action, summary, before_data
  )
  VALUES (
    v_existing.group_id,
    auth.uid(),
    public.get_actor_display_name(v_existing.group_id),
    'expense',
    v_existing.id,
    'delete',
    'Suppression dépense "' || v_existing.title || '"',
    jsonb_build_object('expense', to_jsonb(v_existing), 'splits', v_splits)
  );

  DELETE FROM public.expenses WHERE id = v_existing.id;
  RETURN TRUE;
END;
$$;

-- 4.6 Validation d'un remboursement avec journalisation
CREATE OR REPLACE FUNCTION public.create_settlement_with_audit(
  p_group_id UUID,
  p_from_member_id UUID,
  p_to_member_id UUID,
  p_amount_cents BIGINT,
  p_settlement_date DATE DEFAULT CURRENT_DATE,
  p_note TEXT DEFAULT ''
)
RETURNS public.settlements
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_res public.settlements;
  v_from_name TEXT;
  v_to_name TEXT;
BEGIN
  IF NOT public.has_group_role(p_group_id, ARRAY['admin', 'member']) THEN
    RAISE EXCEPTION 'FORBIDDEN: Droits insuffisants pour enregistrer un remboursement.';
  END IF;

  SELECT display_name INTO v_from_name FROM public.group_members WHERE id = p_from_member_id AND group_id = p_group_id;
  SELECT display_name INTO v_to_name FROM public.group_members WHERE id = p_to_member_id AND group_id = p_group_id;

  IF v_from_name IS NULL OR v_to_name IS NULL THEN
    RAISE EXCEPTION 'INVALID_MEMBERS: Membres invalides pour ce groupe.';
  END IF;

  INSERT INTO public.settlements (group_id, from_member_id, to_member_id, amount_cents, settlement_date, note, created_by)
  VALUES (p_group_id, p_from_member_id, p_to_member_id, p_amount_cents, p_settlement_date, COALESCE(TRIM(p_note), ''), auth.uid())
  RETURNING * INTO v_res;

  INSERT INTO public.audit_logs (
    group_id, actor_user_id, actor_name, entity_type, entity_id, action, summary, after_data
  )
  VALUES (
    p_group_id,
    auth.uid(),
    public.get_actor_display_name(p_group_id),
    'settlement',
    v_res.id,
    'create',
    'Remboursement validé : ' || v_from_name || ' → ' || v_to_name,
    to_jsonb(v_res)
  );

  RETURN v_res;
END;
$$;

-- 4.7 Suppression d'un remboursement avec journalisation
CREATE OR REPLACE FUNCTION public.delete_settlement_with_audit(p_settlement_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing public.settlements;
BEGIN
  SELECT * INTO v_existing FROM public.settlements WHERE id = p_settlement_id FOR UPDATE;
  IF v_existing.id IS NULL THEN
    RETURN FALSE;
  END IF;

  IF NOT public.has_group_role(v_existing.group_id, ARRAY['admin', 'member']) THEN
    RAISE EXCEPTION 'FORBIDDEN: Droits insuffisants.';
  END IF;

  INSERT INTO public.audit_logs (
    group_id, actor_user_id, actor_name, entity_type, entity_id, action, summary, before_data
  )
  VALUES (
    v_existing.group_id,
    auth.uid(),
    public.get_actor_display_name(v_existing.group_id),
    'settlement',
    v_existing.id,
    'delete',
    'Annulation d''un remboursement',
    to_jsonb(v_existing)
  );

  DELETE FROM public.settlements WHERE id = v_existing.id;
  RETURN TRUE;
END;
$$;

-- 4.8 Changement de rôle sécurisé (protège contre la perte du dernier admin)
CREATE OR REPLACE FUNCTION public.update_member_role(
  p_member_id UUID,
  p_new_role TEXT
)
RETURNS public.group_members
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_target public.group_members;
  v_admin_count INTEGER;
  v_updated public.group_members;
BEGIN
  IF p_new_role NOT IN ('admin', 'member', 'viewer') THEN
    RAISE EXCEPTION 'INVALID_ROLE: Rôle inconnu.';
  END IF;

  SELECT * INTO v_target FROM public.group_members WHERE id = p_member_id FOR UPDATE;
  IF v_target.id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Membre introuvable.';
  END IF;

  IF NOT public.has_group_role(v_target.group_id, ARRAY['admin']) THEN
    RAISE EXCEPTION 'FORBIDDEN: Seul un administrateur peut modifier les rôles.';
  END IF;

  IF v_target.role = 'admin' AND p_new_role <> 'admin' THEN
    SELECT COUNT(*) INTO v_admin_count
    FROM public.group_members
    WHERE group_id = v_target.group_id AND role = 'admin' AND is_active = TRUE;

    IF v_admin_count <= 1 THEN
      RAISE EXCEPTION 'LAST_ADMIN: Impossible de rétrograder le dernier administrateur du groupe.';
    END IF;
  END IF;

  UPDATE public.group_members
  SET role = p_new_role
  WHERE id = p_member_id
  RETURNING * INTO v_updated;

  INSERT INTO public.audit_logs (
    group_id, actor_user_id, actor_name, entity_type, entity_id, action, summary, before_data, after_data
  )
  VALUES (
    v_target.group_id,
    auth.uid(),
    public.get_actor_display_name(v_target.group_id),
    'member',
    v_target.id,
    'role_change',
    'Rôle de ' || v_target.display_name || ' : ' || v_target.role || ' → ' || p_new_role,
    jsonb_build_object('role', v_target.role),
    jsonb_build_object('role', p_new_role)
  );

  RETURN v_updated;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. ROW LEVEL SECURITY (RLS) STRICTE PAR GROUPE ET PAR RÔLE
-- ----------------------------------------------------------------------------

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recurring_expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expense_splits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Profiles
DROP POLICY IF EXISTS "profiles_select_self_or_shared_group" ON public.profiles;
CREATE POLICY "profiles_select_self_or_shared_group" ON public.profiles
  FOR SELECT TO authenticated
  USING (
    id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.group_members gm1
      JOIN public.group_members gm2 ON gm1.group_id = gm2.group_id
      WHERE gm1.user_id = auth.uid() AND gm2.user_id = profiles.id
    )
  );

DROP POLICY IF EXISTS "profiles_update_self" ON public.profiles;
CREATE POLICY "profiles_update_self" ON public.profiles
  FOR UPDATE TO authenticated
  USING (id = auth.uid())
  WITH CHECK (id = auth.uid());

-- Groups
DROP POLICY IF EXISTS "groups_select_member" ON public.groups;
CREATE POLICY "groups_select_member" ON public.groups
  FOR SELECT TO authenticated
  USING (public.is_group_member(id) OR created_by = auth.uid());

DROP POLICY IF EXISTS "groups_insert_auth" ON public.groups;
CREATE POLICY "groups_insert_auth" ON public.groups
  FOR INSERT TO authenticated
  WITH CHECK (created_by = auth.uid());

DROP POLICY IF EXISTS "groups_update_admin" ON public.groups;
CREATE POLICY "groups_update_admin" ON public.groups
  FOR UPDATE TO authenticated
  USING (public.has_group_role(id, ARRAY['admin']))
  WITH CHECK (public.has_group_role(id, ARRAY['admin']));

DROP POLICY IF EXISTS "groups_delete_admin" ON public.groups;
CREATE POLICY "groups_delete_admin" ON public.groups
  FOR DELETE TO authenticated
  USING (public.has_group_role(id, ARRAY['admin']));

-- Protection contre l'auto-élévation de privilèges sur group_members
CREATE OR REPLACE FUNCTION public.guard_member_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Les opérations exécutées par un admin (ou sans contexte JWT, ex. migration) sont autorisées
  IF auth.uid() IS NULL OR public.has_group_role(OLD.group_id, ARRAY['admin']) THEN
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role
     OR NEW.group_id IS DISTINCT FROM OLD.group_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.is_active IS DISTINCT FROM OLD.is_active THEN
    RAISE EXCEPTION 'FORBIDDEN: Seul un administrateur peut modifier le rôle ou le statut d''un membre.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_member_update ON public.group_members;
CREATE TRIGGER trg_guard_member_update
  BEFORE UPDATE ON public.group_members
  FOR EACH ROW EXECUTE FUNCTION public.guard_member_update();

-- Protection contre la perte du dernier admin lors d'une suppression
CREATE OR REPLACE FUNCTION public.guard_last_admin_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_other_admins INTEGER;
BEGIN
  IF OLD.role = 'admin' AND OLD.is_active = TRUE THEN
    SELECT COUNT(*) INTO v_other_admins
    FROM public.group_members
    WHERE group_id = OLD.group_id AND id <> OLD.id AND role = 'admin' AND is_active = TRUE;

    -- Autoriser si le groupe lui-même est en cours de suppression (CASCADE)
    IF v_other_admins = 0 AND EXISTS (SELECT 1 FROM public.groups WHERE id = OLD.group_id) THEN
      RAISE EXCEPTION 'LAST_ADMIN: Impossible de retirer le dernier administrateur du groupe.';
    END IF;
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_last_admin_delete ON public.group_members;
CREATE TRIGGER trg_guard_last_admin_delete
  BEFORE DELETE ON public.group_members
  FOR EACH ROW EXECUTE FUNCTION public.guard_last_admin_delete();

-- Group members
DROP POLICY IF EXISTS "members_select_group" ON public.group_members;
CREATE POLICY "members_select_group" ON public.group_members
  FOR SELECT TO authenticated
  USING (public.is_group_member(group_id));

DROP POLICY IF EXISTS "members_insert_admin" ON public.group_members;
CREATE POLICY "members_insert_admin" ON public.group_members
  FOR INSERT TO authenticated
  WITH CHECK (public.has_group_role(group_id, ARRAY['admin']));

DROP POLICY IF EXISTS "members_update_admin_or_self_profile" ON public.group_members;
CREATE POLICY "members_update_admin_or_self_profile" ON public.group_members
  FOR UPDATE TO authenticated
  USING (
    public.has_group_role(group_id, ARRAY['admin'])
    OR user_id = auth.uid()
    OR (user_id IS NULL AND public.has_group_role(group_id, ARRAY['member']))
  )
  WITH CHECK (
    public.has_group_role(group_id, ARRAY['admin'])
    OR user_id = auth.uid()
    OR (user_id IS NULL AND public.has_group_role(group_id, ARRAY['member']))
  );

DROP POLICY IF EXISTS "members_delete_admin" ON public.group_members;
CREATE POLICY "members_delete_admin" ON public.group_members
  FOR DELETE TO authenticated
  USING (public.has_group_role(group_id, ARRAY['admin']));

-- Categories
DROP POLICY IF EXISTS "categories_select_member" ON public.categories;
CREATE POLICY "categories_select_member" ON public.categories
  FOR SELECT TO authenticated
  USING (public.is_group_member(group_id));

DROP POLICY IF EXISTS "categories_write_editor" ON public.categories;
CREATE POLICY "categories_write_editor" ON public.categories
  FOR ALL TO authenticated
  USING (public.has_group_role(group_id, ARRAY['admin', 'member']))
  WITH CHECK (public.has_group_role(group_id, ARRAY['admin', 'member']));

-- Recurring expenses
DROP POLICY IF EXISTS "recurring_select_member" ON public.recurring_expenses;
CREATE POLICY "recurring_select_member" ON public.recurring_expenses
  FOR SELECT TO authenticated
  USING (public.is_group_member(group_id));

DROP POLICY IF EXISTS "recurring_write_editor" ON public.recurring_expenses;
CREATE POLICY "recurring_write_editor" ON public.recurring_expenses
  FOR ALL TO authenticated
  USING (public.has_group_role(group_id, ARRAY['admin', 'member']))
  WITH CHECK (public.has_group_role(group_id, ARRAY['admin', 'member']));

-- Expenses
DROP POLICY IF EXISTS "expenses_select_member" ON public.expenses;
CREATE POLICY "expenses_select_member" ON public.expenses
  FOR SELECT TO authenticated
  USING (public.is_group_member(group_id));

DROP POLICY IF EXISTS "expenses_write_editor" ON public.expenses;
CREATE POLICY "expenses_write_editor" ON public.expenses
  FOR ALL TO authenticated
  USING (public.has_group_role(group_id, ARRAY['admin', 'member']))
  WITH CHECK (public.has_group_role(group_id, ARRAY['admin', 'member']));

-- Expense splits
DROP POLICY IF EXISTS "splits_select_member" ON public.expense_splits;
CREATE POLICY "splits_select_member" ON public.expense_splits
  FOR SELECT TO authenticated
  USING (public.is_group_member(group_id));

DROP POLICY IF EXISTS "splits_write_editor" ON public.expense_splits;
CREATE POLICY "splits_write_editor" ON public.expense_splits
  FOR ALL TO authenticated
  USING (public.has_group_role(group_id, ARRAY['admin', 'member']))
  WITH CHECK (public.has_group_role(group_id, ARRAY['admin', 'member']));

-- Settlements
DROP POLICY IF EXISTS "settlements_select_member" ON public.settlements;
CREATE POLICY "settlements_select_member" ON public.settlements
  FOR SELECT TO authenticated
  USING (public.is_group_member(group_id));

DROP POLICY IF EXISTS "settlements_write_editor" ON public.settlements;
CREATE POLICY "settlements_write_editor" ON public.settlements
  FOR ALL TO authenticated
  USING (public.has_group_role(group_id, ARRAY['admin', 'member']))
  WITH CHECK (public.has_group_role(group_id, ARRAY['admin', 'member']));

-- Audit logs (lecture par tous les membres du groupe, écriture via éditeurs/RPC uniquement)
DROP POLICY IF EXISTS "audit_select_member" ON public.audit_logs;
CREATE POLICY "audit_select_member" ON public.audit_logs
  FOR SELECT TO authenticated
  USING (public.is_group_member(group_id));

DROP POLICY IF EXISTS "audit_insert_editor" ON public.audit_logs;
CREATE POLICY "audit_insert_editor" ON public.audit_logs
  FOR INSERT TO authenticated
  WITH CHECK (public.has_group_role(group_id, ARRAY['admin', 'member']));

-- ----------------------------------------------------------------------------
-- 6. SUPABASE REALTIME (REPLICA IDENTITY FULL + PUBLICATION IDEMPOTENTE)
-- ----------------------------------------------------------------------------

ALTER TABLE public.groups REPLICA IDENTITY FULL;
ALTER TABLE public.group_members REPLICA IDENTITY FULL;
ALTER TABLE public.categories REPLICA IDENTITY FULL;
ALTER TABLE public.expenses REPLICA IDENTITY FULL;
ALTER TABLE public.expense_splits REPLICA IDENTITY FULL;
ALTER TABLE public.settlements REPLICA IDENTITY FULL;
ALTER TABLE public.recurring_expenses REPLICA IDENTITY FULL;
ALTER TABLE public.audit_logs REPLICA IDENTITY FULL;

DO $$
DECLARE
  v_table TEXT;
  v_tables TEXT[] := ARRAY[
    'groups',
    'group_members',
    'categories',
    'expenses',
    'expense_splits',
    'settlements',
    'recurring_expenses',
    'audit_logs'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_tables
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = v_table
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_table);
    END IF;
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 7. SUPABASE STORAGE : BUCKET PRIVÉ `receipts` POUR LES JUSTIFICATIFS
-- ----------------------------------------------------------------------------

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'receipts',
  'receipts',
  FALSE,
  5242880, -- 5 Mo max par justificatif
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf']
)
ON CONFLICT (id) DO UPDATE
  SET public = FALSE,
      file_size_limit = 5242880,
      allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'];

DROP POLICY IF EXISTS "receipts_select_group_member" ON storage.objects;
CREATE POLICY "receipts_select_group_member" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'receipts'
    AND (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
    AND public.is_group_member(((storage.foldername(name))[1])::UUID)
  );

DROP POLICY IF EXISTS "receipts_insert_group_editor" ON storage.objects;
CREATE POLICY "receipts_insert_group_editor" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'receipts'
    AND (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
    AND public.has_group_role(((storage.foldername(name))[1])::UUID, ARRAY['admin', 'member'])
  );

DROP POLICY IF EXISTS "receipts_delete_group_editor" ON storage.objects;
CREATE POLICY "receipts_delete_group_editor" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'receipts'
    AND (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
    AND public.has_group_role(((storage.foldername(name))[1])::UUID, ARRAY['admin', 'member'])
  );

-- ----------------------------------------------------------------------------
-- 8. DROITS D'ACCÈS SCHEMA, TABLES & RPC POUR UTILISATEURS AUTHENTIFIÉS
--    (Les politiques RLS ci-dessus filtrent ensuite strictement par groupe/rôle)
-- ----------------------------------------------------------------------------

GRANT USAGE ON SCHEMA public TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.profiles,
  public.groups,
  public.group_members,
  public.categories,
  public.recurring_expenses,
  public.expenses,
  public.expense_splits,
  public.settlements,
  public.audit_logs
TO authenticated;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;

GRANT EXECUTE ON FUNCTION public.is_group_member(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_group_role(UUID, TEXT[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_group_with_defaults(TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.join_group_by_code(TEXT, TEXT, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rotate_invite_code(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_group_global_budget(UUID, BIGINT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_expense_with_splits(UUID, UUID, INTEGER, TEXT, UUID, UUID, DATE, BIGINT, TEXT, NUMERIC, BIGINT, TEXT, TEXT, TEXT, BOOLEAN, UUID, JSONB, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_expense_with_audit(UUID, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_settlement_with_audit(UUID, UUID, UUID, BIGINT, DATE, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_settlement_with_audit(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_member_role(UUID, TEXT) TO authenticated;
