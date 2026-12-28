import { formatCents } from "./finance.js";
import { SPLIT_MODE_LABELS } from "./config.js";

function csvCell(val) {
  const s = String(val ?? "");
  if (/[;"\n\r]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Exporte toutes les dépenses d'un groupe en CSV (UTF-8 avec BOM pour Excel FR/CH).
 */
export function exportExpensesCSV({ group, members, categories, expenses, splits }) {
  const memberById = new Map(members.map((m) => [m.id, m.display_name]));
  const catById = new Map(categories.map((c) => [c.id, c.label]));
  const splitsByExp = new Map();
  for (const s of splits) {
    if (!splitsByExp.has(s.expense_id)) splitsByExp.set(s.expense_id, []);
    splitsByExp.get(s.expense_id).push(s);
  }

  const headers = [
    "Date",
    "Titre",
    "Catégorie",
    "Payé par",
    "Montant origine",
    "Devise origine",
    "Taux figé",
    `Montant (${group.base_currency})`,
    "Mode répartition",
    "Détail des parts",
    "Notes",
    "Version",
  ];

  const rows = [headers.map(csvCell).join(";")];

  const sorted = [...expenses].sort((a, b) =>
    String(b.expense_date).localeCompare(String(a.expense_date))
  );

  for (const exp of sorted) {
    const expSplits = splitsByExp.get(exp.id) || [];
    const splitSummary = expSplits
      .map(
        (s) =>
          `${memberById.get(s.member_id) || "?"}: ${(s.share_cents / 100).toFixed(2)} ${
            group.base_currency
          }`
      )
      .join(" | ");

    rows.push(
      [
        exp.expense_date,
        exp.title,
        catById.get(exp.category_id) || "Sans catégorie",
        memberById.get(exp.payer_member_id) || "?",
        (exp.amount_orig_cents / 100).toFixed(2),
        exp.orig_currency,
        Number(exp.fx_rate).toFixed(6),
        (exp.amount_group_cents / 100).toFixed(2),
        SPLIT_MODE_LABELS[exp.split_mode] || exp.split_mode,
        splitSummary,
        exp.notes || "",
        exp.version || 1,
      ]
        .map(csvCell)
        .join(";")
    );
  }

  const csvContent = "\uFEFF" + rows.join("\r\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const safeName = (group.name || "budget")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 32);
  downloadBlob(blob, `${safeName}-depenses-${new Date().toISOString().slice(0, 10)}.csv`);
}

/**
 * Exporte une sauvegarde JSON complète du groupe actif.
 */
export function exportGroupJSON(snapshot) {
  const payload = {
    exportedAt: new Date().toISOString(),
    schemaVersion: 2,
    ...snapshot,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json",
  });
  const safeName = (snapshot.group?.name || "budget")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 32);
  downloadBlob(blob, `${safeName}-backup-${new Date().toISOString().slice(0, 10)}.json`);
}

/**
 * Construit un résumé clair prêt à coller dans WhatsApp / iMessage.
 */
export function buildWhatsAppSummary({ group, balances, budgets, transfers, expenses }) {
  const cur = group.base_currency || "CHF";
  const totalSpentCents = expenses.reduce(
    (s, e) => s + Math.trunc(Number(e.amount_group_cents) || 0),
    0
  );
  const totalBudgetCents = budgets.reduce((s, b) => s + b.budgetCents, 0);

  const lines = [
    `*${group.name}* — Bilan collaboratif`,
    `Total dépensé : *${formatCents(totalSpentCents, cur)}* (${expenses.length} dépenses)`,
  ];

  if (totalBudgetCents > 0) {
    lines.push(
      `Budget prévu : ${formatCents(totalBudgetCents, cur)} (reste ${formatCents(
        totalBudgetCents - totalSpentCents,
        cur
      )})`
    );
  }

  lines.push("", "*Soldes des membres :*");
  for (const b of balances) {
    lines.push(
      `• ${b.displayName} : ${formatCents(b.netCents, cur, { showSign: true })} (payé ${formatCents(
        b.paidExpensesCents,
        cur
      )})`
    );
  }

  lines.push("", "*Remboursements suggérés :*");
  if (transfers.length === 0) {
    lines.push("• Tout le monde est à l'équilibre !");
  } else {
    for (const t of transfers) {
      lines.push(`• ${t.fromName} → ${t.toName} : *${formatCents(t.amountCents, cur)}*`);
    }
  }

  const budgetedCats = budgets.filter((c) => c.budgetCents > 0 || c.spentCents > 0);
  if (budgetedCats.length > 0) {
    lines.push("", "*Par catégorie :*");
    for (const c of budgetedCats) {
      const budgetTxt = c.budgetCents > 0 ? ` / ${formatCents(c.budgetCents, cur)}` : "";
      const alertTxt = c.status === "over" ? " [DÉPASSÉ]" : c.status === "warn" ? " [ALERTE]" : "";
      lines.push(`• ${c.short_label || c.label} : ${formatCents(c.spentCents, cur)}${budgetTxt}${alertTxt}`);
    }
  }

  return lines.join("\n");
}
