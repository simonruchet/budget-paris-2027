import { DEMO_STATE_KEY, MEMBER_COLORS } from "./config.js";
import { getLocalISODate, computeSplits } from "./finance.js";
import { generateUuid, slugify } from "./utils.js";

/**
 * Stockage local complet en mode Démo / Hors-ligne pour tester immédiatement
 * toutes les fonctionnalités sans même exécuter le SQL au préalable.
 */
function buildInitialDemoData() {
  const groupId = "demo-paris-2027";
  const simonId = "demo-member-simon";
  const jadeId = "demo-member-jade";
  const leoId = "demo-member-leo";

  const catLogement = "demo-cat-logement";
  const catNourriture = "demo-cat-nourriture";
  const catSorties = "demo-cat-sorties";
  const catNavigo = "demo-cat-navigo";
  const catTrain = "demo-cat-train";
  const catDivers = "demo-cat-divers";

  const exp1 = "demo-exp-1";
  const exp2 = "demo-exp-2";
  const exp3 = "demo-exp-3";
  const today = getLocalISODate();

  return {
    groups: [
      {
        id: groupId,
        name: "Paris 2027 • Simon & Jade",
        description: "43 Rue de Chabrol",
        base_currency: "CHF",
        global_budget_cents: 1039800,
        invite_code: "DEMO2027",
        created_by: "demo-user",
        version: 1,
        created_at: new Date().toISOString(),
      },
    ],
    members: [
      {
        id: simonId,
        group_id: groupId,
        user_id: "demo-user",
        display_name: "Simon",
        role: "admin",
        color: "#2cc7c1",
        initial_grant_cents: 470000,
        is_active: true,
        joined_at: new Date().toISOString(),
      },
      {
        id: jadeId,
        group_id: groupId,
        user_id: null,
        display_name: "Jade",
        role: "member",
        color: "#ca377d",
        initial_grant_cents: 470000,
        is_active: true,
        joined_at: new Date().toISOString(),
      },
      {
        id: leoId,
        group_id: groupId,
        user_id: null,
        display_name: "Léo",
        role: "member",
        color: "#3b82f6",
        initial_grant_cents: 0,
        is_active: true,
        joined_at: new Date().toISOString(),
      },
    ],
    categories: [
      {
        id: catLogement,
        group_id: groupId,
        slug: "logement",
        label: "Logement (Rue de Chabrol)",
        short_label: "Logement",
        color: "#2cc7c1",
        budget_cents: 558000,
        alert_threshold_pct: 85,
        hint: "103 jours • 2'790 CHF / pers.",
        sort_order: 1,
      },
      {
        id: catNourriture,
        group_id: groupId,
        slug: "nourriture",
        label: "Nourriture & courses",
        short_label: "Courses",
        color: "#10b981",
        budget_cents: 195000,
        alert_threshold_pct: 80,
        hint: "~66 CHF / pers. / sem.",
        sort_order: 2,
      },
      {
        id: catSorties,
        group_id: groupId,
        slug: "sorties",
        label: "Bars, concerts & sorties",
        short_label: "Sorties",
        color: "#f97316",
        budget_cents: 125000,
        alert_threshold_pct: 80,
        hint: "~42.50 CHF / pers. / sem.",
        sort_order: 3,
      },
      {
        id: catNavigo,
        group_id: groupId,
        slug: "navigo",
        label: "Métro / RER (Navigo)",
        short_label: "Navigo",
        color: "#ca377d",
        budget_cents: 62600,
        alert_threshold_pct: 85,
        hint: "3× Mois + Avril + unités",
        sort_order: 4,
      },
      {
        id: catTrain,
        group_id: groupId,
        slug: "train",
        label: "Train Lausanne–Paris A/R",
        short_label: "Train A/R",
        color: "#8b5cf6",
        budget_cents: 39200,
        alert_threshold_pct: 85,
        hint: "TGV Lyria + Cartes Avantage",
        sort_order: 5,
      },
      {
        id: catDivers,
        group_id: groupId,
        slug: "divers",
        label: "Divers & imprévus",
        short_label: "Imprévus",
        color: "#3b82f6",
        budget_cents: 60000,
        alert_threshold_pct: 80,
        hint: "Sécurité partagée",
        sort_order: 6,
      },
    ],
    expenses: [
      {
        id: exp1,
        group_id: groupId,
        title: "TGV Lyria Aller-Retour (Simon & Jade)",
        category_id: catTrain,
        payer_member_id: simonId,
        expense_date: today,
        amount_orig_cents: 34000,
        orig_currency: "EUR",
        fx_rate: 0.932,
        amount_group_cents: 31688,
        split_mode: "equal",
        color: null,
        notes: "TGV aller-retour",
        receipt_path: null,
        version: 1,
        created_at: new Date().toISOString(),
      },
      {
        id: exp2,
        group_id: groupId,
        title: "Courses d'arrivée Carrefour",
        category_id: catNourriture,
        payer_member_id: jadeId,
        expense_date: today,
        amount_orig_cents: 9550,
        orig_currency: "EUR",
        fx_rate: 0.932,
        amount_group_cents: 8901,
        split_mode: "equal",
        notes: "Partagé à 3 avec centime résiduel exact",
        receipt_path: null,
        version: 1,
        created_at: new Date().toISOString(),
      },
      {
        id: exp3,
        group_id: groupId,
        title: "Billet concert avancé pour Léo",
        category_id: catSorties,
        payer_member_id: simonId,
        expense_date: today,
        amount_orig_cents: 3500,
        orig_currency: "EUR",
        fx_rate: 0.932,
        amount_group_cents: 3262,
        split_mode: "single",
        notes: "Exemple payé par A, imputé à B",
        receipt_path: null,
        version: 1,
        created_at: new Date().toISOString(),
      },
    ],
    splits: [
      ...computeSplits({
        totalCents: 31688,
        mode: "equal",
        participants: [{ memberId: simonId }, { memberId: jadeId }],
        payerMemberId: simonId,
      }).splits.map((s) => ({
        id: generateUuid(),
        group_id: groupId,
        expense_id: exp1,
        ...s,
      })),
      ...computeSplits({
        totalCents: 8901,
        mode: "equal",
        participants: [{ memberId: simonId }, { memberId: jadeId }, { memberId: leoId }],
        payerMemberId: jadeId,
      }).splits.map((s) => ({
        id: generateUuid(),
        group_id: groupId,
        expense_id: exp2,
        ...s,
      })),
      {
        id: generateUuid(),
        group_id: groupId,
        expense_id: exp3,
        member_id: leoId,
        share_cents: 3262,
        split_value: 100,
      },
    ],
    settlements: [],
    recurring: [
      {
        id: "demo-rec-1",
        group_id: groupId,
        title: "Pass Navigo Mois (Simon & Jade)",
        category_id: catNavigo,
        payer_member_id: simonId,
        amount_orig_cents: 18680,
        orig_currency: "EUR",
        fx_rate: 0.932,
        split_mode: "equal",
        split_config: [
          { memberId: simonId, included: true, value: 1 },
          { memberId: jadeId, included: true, value: 1 },
        ],
        frequency: "monthly",
        next_due_date: today,
        end_date: "2027-03-31",
        is_active: true,
        notes: "93.40 € × 2 chaque mois",
      },
    ],
    auditLogs: [
      {
        id: generateUuid(),
        group_id: groupId,
        actor_name: "Simon",
        entity_type: "group",
        action: "create",
        summary: "Mode démo local initialisé avec 3 dépenses d'exemple",
        created_at: new Date().toISOString(),
      },
    ],
  };
}

function loadDemo() {
  try {
    const raw = localStorage.getItem(DEMO_STATE_KEY);
    if (raw) return JSON.parse(raw);
  } catch (_) {}
  const fresh = buildInitialDemoData();
  saveDemo(fresh);
  return fresh;
}

function saveDemo(db) {
  localStorage.setItem(DEMO_STATE_KEY, JSON.stringify(db));
}

export const demoStore = {
  reset() {
    const fresh = buildInitialDemoData();
    saveDemo(fresh);
    return fresh;
  },

  fetchMyGroups() {
    return loadDemo().groups;
  },

  createGroup({ name, description, baseCurrency, creatorName }) {
    const db = loadDemo();
    const id = generateUuid();
    const group = {
      id,
      name: name.trim(),
      description: description || "",
      base_currency: baseCurrency || "CHF",
      global_budget_cents: 0,
      invite_code: Math.random().toString(36).slice(2, 10).toUpperCase(),
      created_by: "demo-user",
      version: 1,
      created_at: new Date().toISOString(),
    };
    db.groups.unshift(group);
    db.members.push({
      id: generateUuid(),
      group_id: id,
      user_id: "demo-user",
      display_name: creatorName || "Simon",
      role: "admin",
      color: "#2cc7c1",
      initial_grant_cents: 0,
      is_active: true,
      joined_at: new Date().toISOString(),
    });
    db.categories.push(
      { id: generateUuid(), group_id: id, slug: "nourriture", label: "Courses & restos", short_label: "Courses", color: "#10b981", budget_cents: 0, alert_threshold_pct: 80, hint: "", sort_order: 1 },
      { id: generateUuid(), group_id: id, slug: "logement", label: "Logement", short_label: "Logement", color: "#2cc7c1", budget_cents: 0, alert_threshold_pct: 80, hint: "", sort_order: 2 },
      { id: generateUuid(), group_id: id, slug: "transport", label: "Transports", short_label: "Transport", color: "#ca377d", budget_cents: 0, alert_threshold_pct: 80, hint: "", sort_order: 3 },
      { id: generateUuid(), group_id: id, slug: "sorties", label: "Sorties", short_label: "Sorties", color: "#f97316", budget_cents: 0, alert_threshold_pct: 80, hint: "", sort_order: 4 },
      { id: generateUuid(), group_id: id, slug: "divers", label: "Divers", short_label: "Divers", color: "#8b5cf6", budget_cents: 0, alert_threshold_pct: 80, hint: "", sort_order: 5 }
    );
    saveDemo(db);
    return group;
  },

  updateGroupSettings(groupId, patch) {
    const db = loadDemo();
    const g = db.groups.find((x) => x.id === groupId);
    if (!g) throw new Error("Groupe introuvable.");
    if (patch.name !== undefined && patch.name.trim()) g.name = patch.name.trim();
    if (patch.description !== undefined) g.description = String(patch.description).trim();
    if (patch.base_currency !== undefined) g.base_currency = String(patch.base_currency).toUpperCase();
    if (patch.global_budget_cents !== undefined) {
      g.global_budget_cents = Math.max(0, Math.trunc(patch.global_budget_cents));
    }
    g.version = (g.version || 1) + 1;
    saveDemo(db);
    return g;
  },

  deleteGroup(groupId) {
    const db = loadDemo();
    db.groups = db.groups.filter((g) => g.id !== groupId);
    db.members = db.members.filter((m) => m.group_id !== groupId);
    db.categories = db.categories.filter((c) => c.group_id !== groupId);
    db.expenses = db.expenses.filter((e) => e.group_id !== groupId);
    db.splits = db.splits.filter((s) => s.group_id !== groupId);
    db.settlements = db.settlements.filter((s) => s.group_id !== groupId);
    db.recurring = db.recurring.filter((r) => r.group_id !== groupId);
    db.auditLogs = db.auditLogs.filter((a) => a.group_id !== groupId);
    saveDemo(db);
    return true;
  },

  fetchGroupData(groupId) {
    const db = loadDemo();
    return {
      group: db.groups.find((g) => g.id === groupId) || db.groups[0],
      members: db.members.filter((m) => m.group_id === groupId),
      categories: db.categories.filter((c) => c.group_id === groupId),
      expenses: db.expenses
        .filter((e) => e.group_id === groupId)
        .sort((a, b) => String(b.expense_date).localeCompare(String(a.expense_date))),
      splits: db.splits.filter((s) => s.group_id === groupId),
      settlements: db.settlements.filter((s) => s.group_id === groupId),
      recurring: db.recurring.filter((r) => r.group_id === groupId),
      auditLogs: db.auditLogs
        .filter((a) => a.group_id === groupId)
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))),
    };
  },

  saveExpense(payload) {
    const db = loadDemo();
    let exp;
    if (payload.expenseId) {
      exp = db.expenses.find((e) => e.id === payload.expenseId);
      if (!exp) throw new Error("Dépense introuvable.");
      Object.assign(exp, {
        title: payload.title,
        category_id: payload.categoryId || null,
        payer_member_id: payload.payerMemberId,
        expense_date: payload.expenseDate,
        amount_orig_cents: payload.amountOrigCents,
        orig_currency: payload.origCurrency,
        fx_rate: payload.fxRate,
        amount_group_cents: payload.amountGroupCents,
        split_mode: payload.splitMode,
        color: payload.color || null,
        notes: payload.notes || "",
        version: (exp.version || 1) + 1,
      });
      db.splits = db.splits.filter((s) => s.expense_id !== exp.id);
      db.auditLogs.unshift({
        id: generateUuid(),
        group_id: payload.groupId,
        actor_name: "Simon (Démo)",
        entity_type: "expense",
        action: "update",
        summary: `Modification dépense "${exp.title}" (v${exp.version})`,
        created_at: new Date().toISOString(),
      });
    } else {
      exp = {
        id: generateUuid(),
        group_id: payload.groupId,
        title: payload.title,
        category_id: payload.categoryId || null,
        payer_member_id: payload.payerMemberId,
        expense_date: payload.expenseDate,
        amount_orig_cents: payload.amountOrigCents,
        orig_currency: payload.origCurrency,
        fx_rate: payload.fxRate,
        amount_group_cents: payload.amountGroupCents,
        split_mode: payload.splitMode,
        color: payload.color || null,
        notes: payload.notes || "",
        receipt_path: null,
        version: 1,
        created_at: new Date().toISOString(),
      };
      db.expenses.unshift(exp);
      db.auditLogs.unshift({
        id: generateUuid(),
        group_id: payload.groupId,
        actor_name: "Simon (Démo)",
        entity_type: "expense",
        action: "create",
        summary: `Ajout dépense "${exp.title}"`,
        created_at: new Date().toISOString(),
      });
    }
    for (const s of payload.splits) {
      db.splits.push({
        id: generateUuid(),
        group_id: payload.groupId,
        expense_id: exp.id,
        member_id: s.member_id,
        share_cents: s.share_cents,
        split_value: s.split_value ?? 1,
      });
    }
    saveDemo(db);
    return exp;
  },

  deleteExpense(expenseId) {
    const db = loadDemo();
    const exp = db.expenses.find((e) => e.id === expenseId);
    if (!exp) return false;
    db.expenses = db.expenses.filter((e) => e.id !== expenseId);
    db.splits = db.splits.filter((s) => s.expense_id !== expenseId);
    db.auditLogs.unshift({
      id: generateUuid(),
      group_id: exp.group_id,
      actor_name: "Simon (Démo)",
      entity_type: "expense",
      action: "delete",
      summary: `Suppression dépense "${exp.title}"`,
      created_at: new Date().toISOString(),
    });
    saveDemo(db);
    return true;
  },

  createSettlement({ groupId, fromMemberId, toMemberId, amountCents, settlementDate, note }) {
    const db = loadDemo();
    const row = {
      id: generateUuid(),
      group_id: groupId,
      from_member_id: fromMemberId,
      to_member_id: toMemberId,
      amount_cents: amountCents,
      settlement_date: settlementDate,
      note: note || "",
      created_at: new Date().toISOString(),
    };
    db.settlements.unshift(row);
    const fromName = db.members.find((m) => m.id === fromMemberId)?.display_name || "?";
    const toName = db.members.find((m) => m.id === toMemberId)?.display_name || "?";
    db.auditLogs.unshift({
      id: generateUuid(),
      group_id: groupId,
      actor_name: "Simon (Démo)",
      entity_type: "settlement",
      action: "create",
      summary: `Remboursement validé : ${fromName} → ${toName}`,
      created_at: new Date().toISOString(),
    });
    saveDemo(db);
    return row;
  },

  deleteSettlement(settlementId) {
    const db = loadDemo();
    const st = db.settlements.find((s) => s.id === settlementId);
    if (!st) return false;
    db.settlements = db.settlements.filter((s) => s.id !== settlementId);
    db.auditLogs.unshift({
      id: generateUuid(),
      group_id: st.group_id,
      actor_name: "Simon (Démo)",
      entity_type: "settlement",
      action: "delete",
      summary: "Annulation d'un remboursement",
      created_at: new Date().toISOString(),
    });
    saveDemo(db);
    return true;
  },

  saveCategory(groupId, cat) {
    const db = loadDemo();
    if (cat.id) {
      const existing = db.categories.find((c) => c.id === cat.id);
      if (existing) Object.assign(existing, cat);
    } else {
      db.categories.push({
        id: generateUuid(),
        group_id: groupId,
        slug: slugify(cat.label),
        label: cat.label,
        short_label: cat.short_label || cat.label.slice(0, 18),
        color: cat.color || "#2cc7c1",
        budget_cents: cat.budget_cents || 0,
        alert_threshold_pct: cat.alert_threshold_pct || 80,
        hint: cat.hint || "",
        sort_order: db.categories.length + 1,
      });
    }
    saveDemo(db);
  },

  deleteCategory(groupId, cat) {
    const db = loadDemo();
    db.categories = db.categories.filter((c) => c.id !== cat.id);
    saveDemo(db);
  },

  addVirtualMember(groupId, { displayName, role, color, initialGrantCents }) {
    const db = loadDemo();
    const row = {
      id: generateUuid(),
      group_id: groupId,
      user_id: null,
      display_name: displayName.trim(),
      role: role || "member",
      color: color || MEMBER_COLORS[db.members.length % MEMBER_COLORS.length],
      initial_grant_cents: initialGrantCents || 0,
      is_active: true,
      joined_at: new Date().toISOString(),
    };
    db.members.push(row);
    saveDemo(db);
    return row;
  },

  updateMemberRole(memberId, newRole) {
    const db = loadDemo();
    const m = db.members.find((x) => x.id === memberId);
    if (m) m.role = newRole;
    saveDemo(db);
  },

  updateMemberProfile(groupId, memberId, { displayName, color, initialGrantCents }) {
    const db = loadDemo();
    const m = db.members.find((x) => x.id === memberId && x.group_id === groupId);
    if (m) {
      if (displayName && displayName.trim()) m.display_name = displayName.trim();
      if (color) m.color = color;
      if (initialGrantCents !== undefined) m.initial_grant_cents = Math.max(0, Math.trunc(initialGrantCents));
    }
    saveDemo(db);
    return m;
  },

  updateMemberGrant(groupId, memberId, cents) {
    return this.updateMemberProfile(groupId, memberId, { initialGrantCents: cents });
  },

  updateGroupGlobalBudget(groupId, globalBudgetCents) {
    const db = loadDemo();
    const g = db.groups.find((x) => x.id === groupId);
    if (g) g.global_budget_cents = Math.max(0, Math.trunc(globalBudgetCents));
    saveDemo(db);
    return g;
  },

  removeMember(groupId, member) {
    const db = loadDemo();
    db.members = db.members.filter((m) => m.id !== member.id);
    saveDemo(db);
  },

  saveRecurringRule(groupId, rule) {
    const db = loadDemo();
    if (rule.id) {
      const ex = db.recurring.find((r) => r.id === rule.id);
      if (ex) Object.assign(ex, rule);
    } else {
      db.recurring.push({ ...rule, id: generateUuid(), group_id: groupId });
    }
    saveDemo(db);
  },

  deleteRecurringRule(groupId, rule) {
    const db = loadDemo();
    db.recurring = db.recurring.filter((r) => r.id !== rule.id);
    saveDemo(db);
  },

  advanceRecurringRule(groupId, ruleId, nextDueDate) {
    const db = loadDemo();
    const ex = db.recurring.find((r) => r.id === ruleId);
    if (ex) ex.next_due_date = nextDueDate;
    saveDemo(db);
  },
};
