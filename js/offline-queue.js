import { generateUuid } from "./utils.js";

const OUTBOX_KEY = "life_outbox_v2";
const CACHE_KEY = "life_group_cache_v2";

function safeReadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

function safeWriteJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_) {
    // Quota localStorage plein : on échoue sans planter l'UI
  }
}

/**
 * Détecte si une erreur est due à une coupure réseau / hors-ligne (rejouable plus tard).
 */
export function isNetworkError(err) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return true;
  }
  const msg = String(err?.message || err || "").toLowerCase();
  return (
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    msg.includes("load failed") ||
    msg.includes("fetch failed") ||
    msg.includes("network request failed") ||
    msg.includes("the internet connection appears to be offline") ||
    msg.includes("timeout") ||
    msg.includes("err_network")
  );
}

// ============================================================================
// CACHE LOCAL PAR GROUPE (permet l'ouverture & lecture hors-ligne)
// ============================================================================

export function saveGroupSnapshot(groupId, snapshot) {
  if (!groupId || !snapshot) return;
  const all = safeReadJson(CACHE_KEY, {});
  all[groupId] = {
    savedAt: new Date().toISOString(),
    data: snapshot,
  };
  safeWriteJson(CACHE_KEY, all);
}

export function loadGroupSnapshot(groupId) {
  if (!groupId) return null;
  const all = safeReadJson(CACHE_KEY, {});
  return all[groupId]?.data || null;
}

export function deleteGroupSnapshot(groupId) {
  if (!groupId) return;
  const all = safeReadJson(CACHE_KEY, {});
  if (all[groupId]) {
    delete all[groupId];
    safeWriteJson(CACHE_KEY, all);
  }
}

// ============================================================================
// FILE D'ATTENTE HORS-LIGNE (OUTBOX PERSISTANTE)
// ============================================================================

export function getOutbox(groupId = null) {
  const list = safeReadJson(OUTBOX_KEY, []);
  if (!Array.isArray(list)) return [];
  return groupId ? list.filter((op) => op.groupId === groupId) : list;
}

function saveOutbox(list) {
  safeWriteJson(OUTBOX_KEY, list);
}

/**
 * Ajoute une mutation dans la file d'attente hors-ligne avec fusion intelligente
 * (ex: création locale + édition locale -> 1 seule création à jour ;
 * création locale + suppression locale -> annulées proprement).
 */
export function enqueueOperation({ groupId, type, payload, localId = null }) {
  const list = getOutbox();
  const id = localId || `offline-${generateUuid()}`;

  // Fusion création + édition d'un même élément encore jamais synchronisé
  if (type === "expense_save" && payload.expenseId && String(payload.expenseId).startsWith("offline-")) {
    const idx = list.findIndex(
      (op) => op.type === "expense_save" && op.localId === payload.expenseId
    );
    if (idx !== -1) {
      list[idx].payload = { ...payload, expenseId: null };
      list[idx].updatedAt = new Date().toISOString();
      saveOutbox(list);
      return list[idx];
    }
  }

  // Fusion création + suppression d'un élément encore jamais envoyé au serveur
  if (type === "expense_delete" && String(payload.expenseId).startsWith("offline-")) {
    const next = list.filter(
      (op) => !(op.type === "expense_save" && op.localId === payload.expenseId)
    );
    saveOutbox(next);
    return null;
  }

  if (type === "category_delete" && String(payload.cat?.id).startsWith("offline-")) {
    const next = list.filter(
      (op) => !(op.type === "category_save" && op.localId === payload.cat.id)
    );
    saveOutbox(next);
    return null;
  }

  if (type === "settlement_delete" && String(payload.settlementId).startsWith("offline-")) {
    const next = list.filter(
      (op) => !(op.type === "settlement_create" && op.localId === payload.settlementId)
    );
    saveOutbox(next);
    return null;
  }

  // Fusion des mises à jour répétées du budget global
  if (type === "global_budget") {
    const idx = list.findIndex((op) => op.type === "global_budget" && op.groupId === groupId);
    if (idx !== -1) {
      list[idx].payload = payload;
      list[idx].updatedAt = new Date().toISOString();
      saveOutbox(list);
      return list[idx];
    }
  }

  // Fusion des mises à jour répétées d'un même profil membre
  if (type === "member_profile") {
    const idx = list.findIndex(
      (op) =>
        op.type === "member_profile" &&
        op.groupId === groupId &&
        op.payload.memberId === payload.memberId
    );
    if (idx !== -1) {
      list[idx].payload = { ...list[idx].payload, ...payload };
      list[idx].updatedAt = new Date().toISOString();
      saveOutbox(list);
      return list[idx];
    }
  }

  const entry = {
    opId: generateUuid(),
    groupId,
    type,
    payload,
    localId: id,
    createdAt: new Date().toISOString(),
    attempts: 0,
    lastError: null,
  };
  list.push(entry);
  saveOutbox(list);
  return entry;
}

export function removeOperation(opId) {
  const list = getOutbox().filter((op) => op.opId !== opId);
  saveOutbox(list);
}

export function clearOutboxForGroup(groupId) {
  const list = getOutbox().filter((op) => op.groupId !== groupId);
  saveOutbox(list);
}

/**
 * Projette les opérations en attente par-dessus un snapshot de groupe
 * afin que l'UI reflète immédiatement les ajouts/modifs/suppressions hors-ligne.
 */
export function applyOutboxToSnapshot(baseData, groupId) {
  if (!baseData || !baseData.group) return baseData;
  const ops = getOutbox(groupId);
  if (!ops.length) return baseData;

  const data = {
    group: { ...baseData.group },
    members: (baseData.members || []).map((m) => ({ ...m })),
    categories: (baseData.categories || []).map((c) => ({ ...c })),
    expenses: (baseData.expenses || []).map((e) => ({ ...e })),
    splits: (baseData.splits || []).map((s) => ({ ...s })),
    settlements: (baseData.settlements || []).map((s) => ({ ...s })),
    recurring: (baseData.recurring || []).map((r) => ({ ...r })),
    auditLogs: (baseData.auditLogs || []).map((a) => ({ ...a })),
  };

  for (const op of ops) {
    const p = op.payload || {};
    if (op.type === "expense_save") {
      const targetId = p.expenseId || op.localId;
      const idx = data.expenses.findIndex((e) => e.id === targetId);
      const expObj = {
        id: targetId,
        group_id: groupId,
        title: p.title,
        category_id: p.categoryId || null,
        payer_member_id: p.payerMemberId,
        expense_date: p.expenseDate,
        amount_orig_cents: p.amountOrigCents,
        orig_currency: p.origCurrency,
        fx_rate: p.fxRate,
        amount_group_cents: p.amountGroupCents,
        split_mode: p.splitMode,
        color: p.color || null,
        notes: p.notes || "",
        receipt_path: p.receiptPath || null,
        version: p.expectedVersion ? p.expectedVersion + 1 : 1,
        created_at: op.createdAt,
        _pending: true,
      };
      if (idx >= 0) data.expenses[idx] = { ...data.expenses[idx], ...expObj };
      else data.expenses.unshift(expObj);

      data.splits = data.splits.filter((s) => s.expense_id !== targetId);
      for (const sp of p.splits || []) {
        data.splits.push({
          id: `${targetId}-${sp.member_id}`,
          group_id: groupId,
          expense_id: targetId,
          member_id: sp.member_id,
          share_cents: sp.share_cents,
          split_value: sp.split_value ?? 1,
        });
      }
    } else if (op.type === "expense_delete") {
      data.expenses = data.expenses.filter((e) => e.id !== p.expenseId);
      data.splits = data.splits.filter((s) => s.expense_id !== p.expenseId);
    } else if (op.type === "settlement_create") {
      data.settlements.unshift({
        id: op.localId,
        group_id: groupId,
        from_member_id: p.fromMemberId,
        to_member_id: p.toMemberId,
        amount_cents: p.amountCents,
        settlement_date: p.settlementDate,
        note: p.note || "",
        created_at: op.createdAt,
        _pending: true,
      });
    } else if (op.type === "settlement_delete") {
      data.settlements = data.settlements.filter((s) => s.id !== p.settlementId);
    } else if (op.type === "category_save") {
      const cat = p.cat || {};
      const cid = cat.id || op.localId;
      const idx = data.categories.findIndex((c) => c.id === cid);
      const catObj = {
        id: cid,
        group_id: groupId,
        label: cat.label,
        short_label: cat.short_label || cat.label,
        color: cat.color || "#6ea8fe",
        budget_cents: cat.budget_cents || 0,
        alert_threshold_pct: cat.alert_threshold_pct || 80,
        hint: cat.hint || "",
        _pending: true,
      };
      if (idx >= 0) data.categories[idx] = { ...data.categories[idx], ...catObj };
      else data.categories.push(catObj);
    } else if (op.type === "category_delete") {
      data.categories = data.categories.filter((c) => c.id !== p.cat?.id);
    } else if (op.type === "member_profile") {
      const m = data.members.find((x) => x.id === p.memberId);
      if (m) {
        if (p.displayName) m.display_name = p.displayName;
        if (p.color) m.color = p.color;
        if (p.initialGrantCents !== undefined) m.initial_grant_cents = p.initialGrantCents;
        if (p.role) m.role = p.role;
      }
    } else if (op.type === "global_budget") {
      data.group.global_budget_cents = p.globalBudgetCents;
    }
  }

  return data;
}

/**
 * Rejoue les opérations en attente dans l'ordre FIFO via un exécuteur fourni.
 * S'arrête proprement sur erreur réseau (sans perdre la file),
 * signale les conflits de version ou droits sans bloquer le reste de la file.
 */
export async function replayOutbox(executor, groupId = null) {
  const queue = getOutbox(groupId);
  let applied = 0;
  const conflicts = [];
  const droppedErrors = [];

  for (const op of queue) {
    try {
      await executor(op);
      removeOperation(op.opId);
      applied += 1;
    } catch (err) {
      if (isNetworkError(err)) {
        return { applied, remaining: getOutbox(groupId).length, networkError: err, conflicts, droppedErrors };
      }
      const msg = String(err?.message || err || "");
      // Conflit de version ou élément déjà supprimé : on retire de la file et on prévient l'utilisateur
      if (msg.includes("CONFLICT_VERSION") || msg.includes("NOT_FOUND")) {
        removeOperation(op.opId);
        conflicts.push({ op, message: msg });
        continue;
      }
      // Erreur permanente (ex. FORBIDDEN / validation) : ne pas boucler à l'infini
      removeOperation(op.opId);
      droppedErrors.push({ op, message: msg });
    }
  }

  return {
    applied,
    remaining: getOutbox(groupId).length,
    networkError: null,
    conflicts,
    droppedErrors,
  };
}
