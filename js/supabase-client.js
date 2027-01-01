import { SUPABASE_URL, SUPABASE_ANON_KEY, MEMBER_COLORS } from "./config.js";
import { convertToGroupCents, computeSplits, parseAmountToCents } from "./finance.js";
import { slugify } from "./utils.js";

let client = null;
let activeChannel = null;

export function getSupabaseClient() {
  if (client) return client;
  if (!window.supabase || typeof window.supabase.createClient !== "function") {
    throw new Error(
      "Le SDK Supabase n'a pas pu être chargé. Vérifiez votre connexion internet."
    );
  }
  client = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
    realtime: {
      params: {
        eventsPerSecond: 10,
      },
    },
  });
  return client;
}

// ============================================================================
// AUTHENTIFICATION
// ============================================================================

export async function getSession() {
  const sb = getSupabaseClient();
  const { data, error } = await sb.auth.getSession();
  if (error) throw error;
  return data.session;
}

export async function ensureFreshSession() {
  const sb = getSupabaseClient();
  const { data, error } = await sb.auth.getSession();
  if (error) throw error;
  if (!data.session) {
    throw new Error("AUTH_REQUIRED: Session expirée. Reconnecte-toi.");
  }
  // Rafraîchit le JWT si proche d'expiration ou au retour hors-ligne
  const expiresAt = (data.session.expires_at || 0) * 1000;
  if (expiresAt - Date.now() < 5 * 60 * 1000) {
    const refreshed = await sb.auth.refreshSession();
    if (refreshed.error) throw refreshed.error;
    return refreshed.data.session;
  }
  return data.session;
}

export function onAuthStateChange(callback) {
  const sb = getSupabaseClient();
  const { data } = sb.auth.onAuthStateChange((event, session) => {
    callback(event, session);
  });
  return data.subscription;
}

export async function signInWithPassword(email, password) {
  const sb = getSupabaseClient();
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
}

export async function signUpWithPassword(email, password, displayName) {
  const sb = getSupabaseClient();
  const { data, error } = await sb.auth.signUp({
    email,
    password,
    options: {
      data: { display_name: displayName?.trim() || email.split("@")[0] },
      emailRedirectTo: window.location.origin + window.location.pathname,
    },
  });
  if (error) throw error;
  return data;
}

export async function signInWithMagicLink(email, displayName) {
  const sb = getSupabaseClient();
  const { data, error } = await sb.auth.signInWithOtp({
    email,
    options: {
      data: displayName ? { display_name: displayName.trim() } : undefined,
      emailRedirectTo: window.location.origin + window.location.pathname,
    },
  });
  if (error) throw error;
  return data;
}

export async function signOut() {
  unsubscribeRealtime();
  const sb = getSupabaseClient();
  const { error } = await sb.auth.signOut();
  if (error) throw error;
}

export async function fetchMyProfile(userId) {
  const sb = getSupabaseClient();
  const { data, error } = await sb
    .from("profiles")
    .select("*")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

// ============================================================================
// GROUPES & MEMBRES
// ============================================================================

export async function fetchMyGroups() {
  const sb = getSupabaseClient();
  const { data, error } = await sb
    .from("groups")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data || [];
}

export async function createGroup({ name, description, baseCurrency, creatorName, preset }) {
  const sb = getSupabaseClient();
  const { data, error } = await sb.rpc("create_group_with_defaults", {
    p_name: name,
    p_description: description || "",
    p_base_currency: baseCurrency || "CHF",
    p_creator_name: creatorName || null,
    p_preset: preset || "standard",
  });
  if (error) throw error;
  return data;
}

export async function joinGroupByCode(inviteCode, displayName = null) {
  const sb = getSupabaseClient();
  const { data, error } = await sb.rpc("join_group_by_code", {
    p_invite_code: inviteCode,
    p_display_name: displayName || null,
    p_claim_member_id: null,
  });
  if (error) throw error;
  return data; // group_id
}

export async function rotateInviteCode(groupId) {
  const sb = getSupabaseClient();
  const { data, error } = await sb.rpc("rotate_invite_code", {
    p_group_id: groupId,
  });
  if (error) throw error;
  return data;
}

export async function updateGroupSettings(groupId, patch) {
  const sb = getSupabaseClient();
  const { data, error } = await sb
    .from("groups")
    .update(patch)
    .eq("id", groupId)
    .select();
  if (error) throw error;
  if (!data || data.length === 0) {
    throw new Error("FORBIDDEN: Seul un administrateur peut modifier ce groupe.");
  }
  return data[0];
}

export async function updateGroupGlobalBudget(groupId, globalBudgetCents) {
  const sb = getSupabaseClient();
  const { data, error } = await sb.rpc("update_group_global_budget", {
    p_group_id: groupId,
    p_global_budget_cents: globalBudgetCents,
  });
  if (error) {
    // Fallback si la RPC n'est pas encore déployée côté SQL
    const msg = String(error.message || "");
    if (msg.includes("update_group_global_budget") || msg.includes("42883")) {
      const fb = await sb
        .from("groups")
        .update({ global_budget_cents: globalBudgetCents })
        .eq("id", groupId)
        .select()
        .single();
      if (fb.error) throw fb.error;
      return fb.data;
    }
    throw error;
  }
  return data;
}

export async function deleteGroup(groupId) {
  const sb = getSupabaseClient();
  // 1. Nettoyage Storage des justificatifs liés au groupe (évite tout fichier orphelin)
  try {
    const { data: exps } = await sb
      .from("expenses")
      .select("receipt_path")
      .eq("group_id", groupId)
      .not("receipt_path", "is", null);
    const paths = (exps || []).map((e) => e.receipt_path).filter(Boolean);
    if (paths.length > 0) {
      await sb.storage.from("receipts").remove(paths).catch(() => {});
    }
  } catch (_) {
    // Non-bloquant si Storage inaccessible
  }

  // 2. Suppression réelle dans l'ordre des FK RESTRICT (évite erreur 23503 sur payer_member_id/member_id)
  const childTables = ["expense_splits", "expenses", "settlements", "recurring_expenses"];
  for (const tbl of childTables) {
    const { error } = await sb.from(tbl).delete().eq("group_id", groupId);
    if (error) throw error;
  }

  // 3. Suppression réelle du groupe (cascade sur categories, group_members, audit_logs)
  const { data, error } = await sb.from("groups").delete().eq("id", groupId).select("id");
  if (error) throw error;
  if (!data || data.length === 0) {
    throw new Error("FORBIDDEN: Seul un administrateur peut supprimer ce groupe.");
  }
  return true;
}

export async function addVirtualMember(groupId, { displayName, role = "member", color, initialGrantCents = 0 }) {
  const sb = getSupabaseClient();
  const { data, error } = await sb
    .from("group_members")
    .insert({
      group_id: groupId,
      user_id: null,
      display_name: displayName.trim(),
      role,
      color: color || MEMBER_COLORS[Math.floor(Math.random() * MEMBER_COLORS.length)],
      initial_grant_cents: initialGrantCents,
    })
    .select()
    .single();
  if (error) throw error;
  await logAudit(groupId, "member", data.id, "create", `Membre invité "${data.display_name}" ajouté`, null, data);
  return data;
}

export async function updateMemberRole(memberId, newRole) {
  const sb = getSupabaseClient();
  const { data, error } = await sb.rpc("update_member_role", {
    p_member_id: memberId,
    p_new_role: newRole,
  });
  if (error) throw error;
  return data;
}

export async function updateMemberProfile(groupId, memberId, { displayName, color, initialGrantCents }) {
  const sb = getSupabaseClient();
  const patch = {};
  if (displayName !== undefined && displayName.trim()) patch.display_name = displayName.trim();
  if (color !== undefined) patch.color = color;
  if (initialGrantCents !== undefined) patch.initial_grant_cents = Math.max(0, Math.trunc(initialGrantCents));

  const { data, error } = await sb
    .from("group_members")
    .update(patch)
    .eq("id", memberId)
    .eq("group_id", groupId)
    .select()
    .single();
  if (error) throw error;
  await logAudit(
    groupId,
    "member",
    memberId,
    "update",
    `Profil de ${data.display_name} mis à jour`,
    null,
    patch
  );
  return data;
}

export async function updateMemberGrant(groupId, memberId, initialGrantCents) {
  return updateMemberProfile(groupId, memberId, { initialGrantCents });
}

export async function removeMember(groupId, member) {
  const sb = getSupabaseClient();
  const { error } = await sb.from("group_members").delete().eq("id", member.id);
  if (error) throw error;
  await logAudit(groupId, "member", member.id, "delete", `Membre "${member.display_name}" retiré`, member, null);
}

// ============================================================================
// CHARGEMENT COMPLET D'UN GROUPE (pagination auto > 1000 lignes pour 0 troncature)
// ============================================================================

async function fetchAllPaginated(buildQuery, pageSize = 1000) {
  const all = [];
  let from = 0;
  for (let page = 0; page < 50; page++) {
    const { data, error } = await buildQuery().range(from, from + pageSize - 1);
    if (error) return { data: null, error };
    if (Array.isArray(data) && data.length > 0) {
      all.push(...data);
    }
    if (!data || data.length < pageSize) break;
    from += pageSize;
  }
  return { data: all, error: null };
}

export async function fetchGroupData(groupId) {
  const sb = getSupabaseClient();
  const [
    groupRes,
    membersRes,
    catsRes,
    expsRes,
    splitsRes,
    settlementsRes,
    recurringRes,
    auditRes,
  ] = await Promise.all([
    sb.from("groups").select("*").eq("id", groupId).single(),
    sb
      .from("group_members")
      .select("*")
      .eq("group_id", groupId)
      .order("joined_at", { ascending: true }),
    sb
      .from("categories")
      .select("*")
      .eq("group_id", groupId)
      .order("sort_order", { ascending: true })
      .order("created_at", { ascending: true }),
    fetchAllPaginated(() =>
      sb
        .from("expenses")
        .select("*")
        .eq("group_id", groupId)
        .order("expense_date", { ascending: false })
        .order("created_at", { ascending: false })
    ),
    fetchAllPaginated(() =>
      sb
        .from("expense_splits")
        .select("*")
        .eq("group_id", groupId)
        .order("created_at", { ascending: true })
    ),
    fetchAllPaginated(() =>
      sb
        .from("settlements")
        .select("*")
        .eq("group_id", groupId)
        .order("settlement_date", { ascending: false })
        .order("created_at", { ascending: false })
    ),
    sb
      .from("recurring_expenses")
      .select("*")
      .eq("group_id", groupId)
      .order("next_due_date", { ascending: true }),
    sb
      .from("audit_logs")
      .select("*")
      .eq("group_id", groupId)
      .order("created_at", { ascending: false })
      .limit(15),
  ]);

  for (const res of [
    groupRes,
    membersRes,
    catsRes,
    expsRes,
    splitsRes,
    settlementsRes,
    recurringRes,
    auditRes,
  ]) {
    if (res.error) throw res.error;
  }

  return {
    group: groupRes.data,
    members: membersRes.data || [],
    categories: catsRes.data || [],
    expenses: expsRes.data || [],
    splits: splitsRes.data || [],
    settlements: settlementsRes.data || [],
    recurring: recurringRes.data || [],
    auditLogs: auditRes.data || [],
  };
}

// ============================================================================
// DÉPENSES (RPC ATOMIQUES + CONTRÔLE DE VERSION OPTIMISTE)
// ============================================================================

export async function saveExpense(payload) {
  const sb = getSupabaseClient();
  const baseArgs = {
    p_group_id: payload.groupId,
    p_expense_id: payload.expenseId || null,
    p_expected_version: payload.expectedVersion ?? null,
    p_title: payload.title,
    p_category_id: payload.categoryId || null,
    p_payer_member_id: payload.payerMemberId,
    p_expense_date: payload.expenseDate,
    p_amount_orig_cents: payload.amountOrigCents,
    p_orig_currency: payload.origCurrency,
    p_fx_rate: payload.fxRate,
    p_amount_group_cents: payload.amountGroupCents,
    p_split_mode: payload.splitMode,
    p_notes: payload.notes || "",
    p_receipt_path: payload.receiptPath || null,
    p_clear_receipt: Boolean(payload.clearReceipt),
    p_recurring_id: payload.recurringId || null,
    p_splits: payload.splits,
  };

  let { data, error } = await sb.rpc("upsert_expense_with_splits", {
    ...baseArgs,
    p_color: payload.color || null,
  });

  // Fallback transparent si le schéma SQL v2.1 (p_color) n'a pas encore été ré-exécuté
  if (error && String(error.message || "").includes("p_color")) {
    const retry = await sb.rpc("upsert_expense_with_splits", baseArgs);
    data = retry.data;
    error = retry.error;
  }

  if (error) throw error;
  return data;
}

export async function deleteExpense(expenseId, expectedVersion = null) {
  const sb = getSupabaseClient();
  const { data, error } = await sb.rpc("delete_expense_with_audit", {
    p_expense_id: expenseId,
    p_expected_version: expectedVersion,
  });
  if (error) throw error;
  return data;
}

// ============================================================================
// REMBOURSEMENTS
// ============================================================================

export async function createSettlement({
  groupId,
  fromMemberId,
  toMemberId,
  amountCents,
  settlementDate,
  note,
}) {
  const sb = getSupabaseClient();
  const { data, error } = await sb.rpc("create_settlement_with_audit", {
    p_group_id: groupId,
    p_from_member_id: fromMemberId,
    p_to_member_id: toMemberId,
    p_amount_cents: amountCents,
    p_settlement_date: settlementDate,
    p_note: note || "",
  });
  if (error) throw error;
  return data;
}

export async function deleteSettlement(settlementId) {
  const sb = getSupabaseClient();
  const { data, error } = await sb.rpc("delete_settlement_with_audit", {
    p_settlement_id: settlementId,
  });
  if (error) throw error;
  return data;
}

// ============================================================================
// CATÉGORIES & ENVELOPPES BUDGÉTAIRES
// ============================================================================

export async function saveCategory(groupId, cat) {
  const sb = getSupabaseClient();
  if (cat.id) {
    const { data, error } = await sb
      .from("categories")
      .update({
        label: cat.label.trim(),
        short_label: (cat.short_label || cat.label).trim().slice(0, 24),
        color: cat.color || "#2cc7c1",
        budget_cents: cat.budget_cents,
        alert_threshold_pct: cat.alert_threshold_pct || 80,
        hint: cat.hint || "",
      })
      .eq("id", cat.id)
      .eq("group_id", groupId)
      .select()
      .single();
    if (error) throw error;
    await logAudit(groupId, "category", data.id, "update", `Budget "${data.label}" mis à jour`, null, data);
    return data;
  } else {
    const slug = slugify(cat.short_label || cat.label) + "-" + Date.now().toString(36).slice(-3);
    const { data, error } = await sb
      .from("categories")
      .insert({
        group_id: groupId,
        slug,
        label: cat.label.trim(),
        short_label: (cat.short_label || cat.label).trim().slice(0, 24),
        color: cat.color || "#2cc7c1",
        budget_cents: cat.budget_cents || 0,
        alert_threshold_pct: cat.alert_threshold_pct || 80,
        hint: cat.hint || "",
        sort_order: cat.sort_order ?? 99,
      })
      .select()
      .single();
    if (error) throw error;
    await logAudit(groupId, "category", data.id, "create", `Catégorie "${data.label}" ajoutée`, null, data);
    return data;
  }
}

export async function deleteCategory(groupId, cat) {
  const sb = getSupabaseClient();
  const { error } = await sb.from("categories").delete().eq("id", cat.id).eq("group_id", groupId);
  if (error) throw error;
  await logAudit(groupId, "category", cat.id, "delete", `Catégorie "${cat.label}" supprimée`, cat, null);
}

// ============================================================================
// DÉPENSES RÉCURRENTES
// ============================================================================

export async function saveRecurringRule(groupId, rule) {
  const sb = getSupabaseClient();
  const row = {
    group_id: groupId,
    title: rule.title.trim(),
    category_id: rule.category_id || null,
    payer_member_id: rule.payer_member_id,
    amount_orig_cents: rule.amount_orig_cents,
    orig_currency: rule.orig_currency,
    fx_rate: rule.fx_rate,
    split_mode: rule.split_mode || "equal",
    split_config: rule.split_config || [],
    frequency: rule.frequency,
    next_due_date: rule.next_due_date,
    end_date: rule.end_date || null,
    is_active: rule.is_active !== false,
    notes: rule.notes || "",
  };

  if (rule.id) {
    const { data, error } = await sb
      .from("recurring_expenses")
      .update(row)
      .eq("id", rule.id)
      .eq("group_id", groupId)
      .select()
      .single();
    if (error) throw error;
    await logAudit(groupId, "recurring", data.id, "update", `Récurrence "${data.title}" modifiée`, null, data);
    return data;
  } else {
    const { data, error } = await sb
      .from("recurring_expenses")
      .insert(row)
      .select()
      .single();
    if (error) throw error;
    await logAudit(groupId, "recurring", data.id, "create", `Récurrence "${data.title}" créée`, null, data);
    return data;
  }
}

export async function deleteRecurringRule(groupId, rule) {
  const sb = getSupabaseClient();
  const { error } = await sb
    .from("recurring_expenses")
    .delete()
    .eq("id", rule.id)
    .eq("group_id", groupId);
  if (error) throw error;
  await logAudit(groupId, "recurring", rule.id, "delete", `Récurrence "${rule.title}" supprimée`, rule, null);
}

export async function advanceRecurringRule(groupId, ruleId, nextDueDate) {
  const sb = getSupabaseClient();
  const { error } = await sb
    .from("recurring_expenses")
    .update({ next_due_date: nextDueDate })
    .eq("id", ruleId)
    .eq("group_id", groupId);
  if (error) throw error;
}

// ============================================================================
// JUSTIFICATIFS (SUPABASE STORAGE `receipts`)
// ============================================================================

export async function uploadReceipt(groupId, file) {
  const sb = getSupabaseClient();
  const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "");
  const path = `${groupId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const { error } = await sb.storage.from("receipts").upload(path, file, {
    cacheControl: "3600",
    upsert: false,
    contentType: file.type || "image/jpeg",
  });
  if (error) throw error;
  return path;
}

export async function getReceiptSignedUrl(path) {
  const sb = getSupabaseClient();
  const { data, error } = await sb.storage.from("receipts").createSignedUrl(path, 600);
  if (error) throw error;
  return data.signedUrl;
}

export async function deleteReceiptFile(path) {
  if (!path) return;
  const sb = getSupabaseClient();
  await sb.storage.from("receipts").remove([path]);
}

// ============================================================================
// IMPORT DE L'ANCIENNE TABLE `paris_expenses` (sans la modifier)
// ============================================================================

export async function importLegacyParisExpenses(group, members, categories) {
  const sb = getSupabaseClient();
  const { data: legacyRows, error } = await sb
    .from("paris_expenses")
    .select("*")
    .order("exp_date", { ascending: true });

  if (error) {
    throw new Error(
      "Impossible de lire la table legacy paris_expenses (absente ou bloquée par RLS) : " +
        error.message
    );
  }
  if (!legacyRows || legacyRows.length === 0) {
    return 0;
  }

  const findMember = (keyword) =>
    members.find((m) => m.display_name.toLowerCase().includes(keyword)) || members[0];
  const simon = findMember("simon");
  const jade = findMember("jade") || members[1] || members[0];
  const catBySlug = new Map(categories.map((c) => [c.slug, c.id]));

  let imported = 0;
  for (const r of legacyRows) {
    const origCur = (r.currency || "CHF").toUpperCase();
    const amountChfCents = parseAmountToCents(r.amount_chf);
    const amountEurCents = parseAmountToCents(r.amount_eur);
    const amountOrigCents = origCur === "EUR" ? amountEurCents : amountChfCents;
    const fxRate =
      origCur === "EUR" && amountEurCents > 0
        ? Number((amountChfCents / amountEurCents).toFixed(6))
        : 1;
    const amountGroupCents =
      group.base_currency === "CHF"
        ? amountChfCents
        : convertToGroupCents(amountOrigCents, fxRate, origCur, group.base_currency);

    if (amountOrigCents <= 0 || amountGroupCents <= 0) continue;

    const payer =
      r.payer === "jade" ? jade : simon;
    const splitMembers =
      simon.id === jade.id
        ? [{ memberId: simon.id }]
        : [{ memberId: simon.id }, { memberId: jade.id }];

    const splitRes = computeSplits({
      totalCents: amountGroupCents,
      mode: "equal",
      participants: splitMembers,
      payerMemberId: payer.id,
    });

    await saveExpense({
      groupId: group.id,
      title: r.title || "Dépense importée",
      categoryId: catBySlug.get(r.cat_id) || categories[0]?.id || null,
      payerMemberId: payer.id,
      expenseDate: r.exp_date || new Date().toISOString().slice(0, 10),
      amountOrigCents,
      origCurrency: origCur,
      fxRate,
      amountGroupCents,
      splitMode: "equal",
      notes: `Importé depuis paris_expenses (id ${r.id}${r.payer === "shared" ? ", payé 50/50" : ""})`,
      splits: splitRes.splits,
    });
    imported++;
  }

  return imported;
}

// ============================================================================
// AUDIT HELPER & REALTIME
// ============================================================================

async function logAudit(groupId, entityType, entityId, action, summary, beforeData, afterData) {
  try {
    const sb = getSupabaseClient();
    const { data: userData } = await sb.auth.getUser();
    await sb.from("audit_logs").insert({
      group_id: groupId,
      actor_user_id: userData?.user?.id || null,
      actor_name: userData?.user?.user_metadata?.display_name || userData?.user?.email || "Membre",
      entity_type: entityType,
      entity_id: entityId,
      action,
      summary,
      before_data: beforeData,
      after_data: afterData,
    });
  } catch (_) {
    // Non-blocking audit fallback
  }
}

export function subscribeGroupRealtime(groupId, onChange, onStatus) {
  unsubscribeRealtime();
  const sb = getSupabaseClient();
  const tables = [
    "group_members",
    "categories",
    "expenses",
    "expense_splits",
    "settlements",
    "recurring_expenses",
    "audit_logs",
  ];

  let channel = sb.channel(`group-sync-${groupId}`);

  channel = channel.on(
    "postgres_changes",
    { event: "*", schema: "public", table: "groups", filter: `id=eq.${groupId}` },
    (payload) => onChange("groups", payload)
  );

  for (const tbl of tables) {
    channel = channel.on(
      "postgres_changes",
      { event: "*", schema: "public", table: tbl, filter: `group_id=eq.${groupId}` },
      (payload) => onChange(tbl, payload)
    );
  }

  activeChannel = channel.subscribe((status) => {
    if (onStatus) onStatus(status);
  });

  return activeChannel;
}

export function unsubscribeRealtime() {
  if (activeChannel && client) {
    client.removeChannel(activeChannel);
    activeChannel = null;
  }
}
