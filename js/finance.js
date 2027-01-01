/**
 * Moteur financier 100 % en centimes entiers (zéro erreur de virgule flottante).
 *
 * RÈGLE EXPLICITE DU CENTIME RÉSIDUEL (Méthode du plus fort reste / Hamilton) :
 * ----------------------------------------------------------------------------
 * Pour toute répartition dont la division exacte ne tombe pas juste (ex: 10.00 CHF / 3) :
 *   1. Chaque participant reçoit d'abord la partie entière plancher : floor(exactShare).
 *   2. Le reste R = totalCents - sum(floorShares) (toujours 0 <= R < N) est distribué
 *      à raison de +1 centime aux R participants ayant le plus grand reste fractionnaire.
 *   3. En cas d'égalité exacte de reste fractionnaire (ex: 3 parts égales sur 10.00 CHF),
 *      le départage est 100 % déterministe :
 *        - On place le payeur en dernier (il a déjà avancé les fonds),
 *        - Puis tri lexicographique croissant sur `memberId`.
 *   Invariant garanti : sum(shareCents) === totalCents à 100 % des cas.
 */

/**
 * Convertit une saisie texte ou numérique en centimes entiers sans flottant imprécis.
 * Accepte virgule ou point, espaces insécables et apostrophes suisses (ex: "1'234,50").
 * @param {string|number} raw
 * @returns {number} Entier en centimes (0 si invalide)
 */
export function parseAmountToCents(raw) {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return 0;
    return Math.round(raw * 100);
  }
  if (typeof raw !== "string") return 0;
  const cleaned = raw.trim().replace(/[\s'’_]/g, "").replace(",", ".");
  if (!cleaned) return 0;
  const match = cleaned.match(/^(-)?(\d+)(?:\.(\d*))?$/);
  if (!match) return 0;
  const sign = match[1] ? -1 : 1;
  const intPart = parseInt(match[2], 10);
  const fracRaw = match[3] || "";
  // Arrondi demi-supérieur sur la 3e décimale si présente
  const padded = (fracRaw + "000").slice(0, 3);
  let cents = parseInt(padded.slice(0, 2), 10);
  const thirdDigit = parseInt(padded[2], 10);
  if (thirdDigit >= 5) {
    cents += 1;
  }
  return sign * (intPart * 100 + cents);
}

/**
 * Convertit un nombre décimal (taux de change, poids, pourcentage) en entier mis à l'échelle (micros = 10^6)
 * pour effectuer des calculs entiers exacts.
 * @param {string|number} raw
 * @param {number} decimals
 * @returns {number}
 */
export function parseScaledInt(raw, decimals = 6) {
  const str = String(raw ?? "")
    .trim()
    .replace(/[\s'’_]/g, "")
    .replace(",", ".");
  if (!str) return 0;
  const match = str.match(/^(-)?(\d+)(?:\.(\d*))?$/);
  if (!match) return 0;
  const sign = match[1] ? -1 : 1;
  const intPart = parseInt(match[2], 10);
  const fracRaw = match[3] || "";
  const scale = 10 ** decimals;
  const padded = (fracRaw + "0".repeat(decimals + 1)).slice(0, decimals + 1);
  let fracVal = parseInt(padded.slice(0, decimals), 10);
  if (parseInt(padded[decimals], 10) >= 5) fracVal += 1;
  return sign * (intPart * scale + fracVal);
}

/**
 * Convertit un montant en centimes d'une devise d'origine vers les centimes de la devise du groupe
 * en utilisant un taux figé (`fxRate` = combien vaut 1 unité origCurrency en groupCurrency).
 * Utilise BigInt pour garantir zéro débordement et arrondi demi-supérieur déterministe.
 * @param {number} amountOrigCents
 * @param {number|string} fxRate
 * @param {string} origCurrency
 * @param {string} groupCurrency
 * @returns {number}
 */
export function convertToGroupCents(
  amountOrigCents,
  fxRate,
  origCurrency,
  groupCurrency
) {
  const orig = Math.trunc(Number(amountOrigCents) || 0);
  if (orig === 0) return 0;
  if (
    origCurrency &&
    groupCurrency &&
    origCurrency.toUpperCase() === groupCurrency.toUpperCase()
  ) {
    return orig;
  }
  const rateMicros = parseScaledInt(fxRate, 6);
  if (rateMicros <= 0) return orig;

  const sign = orig < 0 ? -1n : 1n;
  const absOrig = BigInt(Math.abs(orig));
  const scaled = absOrig * BigInt(rateMicros);
  const half = 500000n;
  const rounded = (scaled + half) / 1000000n;
  const result = Number(sign * rounded);
  return result === 0 && orig !== 0 ? (orig > 0 ? 1 : -1) : result;
}

/**
 * Formate un montant en centimes pour l'affichage (format suisse/français avec apostrophe).
 * @param {number} cents
 * @param {string} currency
 * @param {{ showSign?: boolean, compact?: boolean }} opts
 * @returns {string}
 */
export function formatCents(cents, currency = "CHF", opts = {}) {
  const value = Math.trunc(Number(cents) || 0);
  const neg = value < 0;
  const abs = Math.abs(value);
  const whole = Math.floor(abs / 100);
  const rem = abs % 100;

  const wholeStr = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, "'");
  const fracStr =
    opts.compact && rem === 0 ? "" : "." + String(rem).padStart(2, "0");

  const sign = neg ? "-" : opts.showSign && value > 0 ? "+" : "";
  const cur = (currency || "CHF").toUpperCase();
  const symMap = {
    EUR: "€",
    USD: "$",
    GBP: "£",
    JPY: "¥",
  };

  if (cur === "USD" || cur === "GBP" || cur === "JPY") {
    return `${sign}${symMap[cur]}${wholeStr}${fracStr}`;
  }
  const suffix = symMap[cur] || cur;
  return `${sign}${wholeStr}${fracStr} ${suffix}`;
}

/**
 * Retourne la date locale YYYY-MM-DD (évite le bug UTC de toISOString() après minuit).
 * @param {Date} date
 * @returns {string}
 */
export function getLocalISODate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Répartit `totalCents` selon des poids entiers positifs via la méthode du plus fort reste
 * avec départage déterministe (payeur en dernier, puis memberId ascendant).
 *
 * @param {number} totalCents
 * @param {Array<{ memberId: string, weightInt: number, splitValue: number }>} entries
 * @param {string|null} payerMemberId
 * @returns {{ splits: Array<{ member_id: string, share_cents: number, split_value: number }>, residualCents: number, residualRule: string }}
 */
function allocateByLargestRemainder(totalCents, entries, payerMemberId = null) {
  const total = Math.trunc(totalCents);
  const valid = entries.filter((e) => e.weightInt > 0);
  if (valid.length === 0) {
    throw new Error("Au moins un participant avec une part positive est requis.");
  }

  const totalWeight = valid.reduce((acc, e) => acc + BigInt(e.weightInt), 0n);
  const totalBig = BigInt(total);

  const items = valid.map((e) => {
    const numerator = totalBig * BigInt(e.weightInt);
    const floorShare = Number(numerator / totalWeight);
    const remainder = numerator % totalWeight; // numérateur du reste exact (dénominateur commun = totalWeight)
    return {
      member_id: e.memberId,
      share_cents: floorShare,
      split_value: e.splitValue,
      remainder,
      isPayer: payerMemberId !== null && e.memberId === payerMemberId,
    };
  });

  const floorSum = items.reduce((s, it) => s + it.share_cents, 0);
  const residualCents = total - floorSum;

  if (residualCents > 0) {
    // Tri décroissant par reste exact ; égalité -> payeur en dernier -> member_id ascendant
    const ranked = [...items].sort((a, b) => {
      if (a.remainder !== b.remainder) {
        return b.remainder > a.remainder ? 1 : -1;
      }
      if (a.isPayer !== b.isPayer) {
        return a.isPayer ? 1 : -1;
      }
      return String(a.member_id).localeCompare(String(b.member_id));
    });

    for (let i = 0; i < residualCents; i++) {
      ranked[i].share_cents += 1;
    }
  }

  // Conserve l'ordre initial des participants
  const splits = items.map(({ member_id, share_cents, split_value }) => ({
    member_id,
    share_cents,
    split_value,
  }));

  return {
    splits,
    residualCents,
    residualRule:
      residualCents === 0
        ? "Division exacte (0 centime résiduel)"
        : `${residualCents} centime${residualCents > 1 ? "s" : ""} résiduel${
            residualCents > 1 ? "s" : ""
          } attribué${
            residualCents > 1 ? "s" : ""
          } au plus fort reste (payeur exempté en priorité)`,
  };
}

/**
 * Calcule les parts en centimes pour tous les modes de répartition supportés.
 *
 * @param {{
 *   totalCents: number,
 *   mode: 'equal'|'exact'|'percentage'|'weights'|'single',
 *   participants: Array<{ memberId: string, included?: boolean, value?: number|string }>,
 *   payerMemberId?: string|null,
 *   singleTargetMemberId?: string|null
 * }} params
 * @returns {{
 *   valid: boolean,
 *   error?: string,
 *   splits: Array<{ member_id: string, share_cents: number, split_value: number }>,
 *   residualCents: number,
 *   residualRule: string
 * }}
 */
export function computeSplits({
  totalCents,
  mode,
  participants,
  payerMemberId = null,
  singleTargetMemberId = null,
}) {
  const total = Math.trunc(Number(totalCents) || 0);
  if (total <= 0) {
    return {
      valid: false,
      error: "Le montant total doit être supérieur à 0.",
      splits: [],
      residualCents: 0,
      residualRule: "",
    };
  }

  if (mode === "single") {
    const targetId =
      singleTargetMemberId ||
      participants.find((p) => p.included !== false)?.memberId;
    if (!targetId) {
      return {
        valid: false,
        error: "Sélectionnez le bénéficiaire de cette dépense.",
        splits: [],
        residualCents: 0,
        residualRule: "",
      };
    }
    return {
      valid: true,
      splits: [{ member_id: targetId, share_cents: total, split_value: 100 }],
      residualCents: 0,
      residualRule: "Imputation intégrale (100 %) à un seul membre",
    };
  }

  const active = (participants || []).filter((p) => p.included !== false);
  if (active.length === 0) {
    return {
      valid: false,
      error: "Incluez au moins un participant dans la répartition.",
      splits: [],
      residualCents: 0,
      residualRule: "",
    };
  }

  if (mode === "equal") {
    const entries = active.map((p) => ({
      memberId: p.memberId,
      weightInt: 1,
      splitValue: 1,
    }));
    return {
      valid: true,
      ...allocateByLargestRemainder(total, entries, payerMemberId),
    };
  }

  if (mode === "weights") {
    const entries = active.map((p) => {
      const scaled = parseScaledInt(p.value ?? 1, 4);
      return {
        memberId: p.memberId,
        weightInt: scaled,
        splitValue: scaled / 10000,
      };
    });
    if (entries.some((e) => e.weightInt < 0)) {
      return {
        valid: false,
        error: "Les parts pondérées ne peuvent pas être négatives.",
        splits: [],
        residualCents: 0,
        residualRule: "",
      };
    }
    const positive = entries.filter((e) => e.weightInt > 0);
    if (positive.length === 0) {
      return {
        valid: false,
        error: "La somme des parts doit être supérieure à 0.",
        splits: [],
        residualCents: 0,
        residualRule: "",
      };
    }
    return {
      valid: true,
      ...allocateByLargestRemainder(total, positive, payerMemberId),
    };
  }

  if (mode === "percentage") {
    // Pourcentages stockés en centièmes de % (100.00 % === 10000 basis points)
    const entries = active.map((p) => {
      const bp = parseScaledInt(p.value ?? 0, 2);
      return {
        memberId: p.memberId,
        weightInt: bp,
        splitValue: bp / 100,
      };
    });
    if (entries.some((e) => e.weightInt < 0)) {
      return {
        valid: false,
        error: "Les pourcentages doivent être positifs.",
        splits: [],
        residualCents: 0,
        residualRule: "",
      };
    }
    const sumBp = entries.reduce((s, e) => s + e.weightInt, 0);
    if (sumBp !== 10000) {
      const diffPct = ((10000 - sumBp) / 100).toFixed(2);
      return {
        valid: false,
        error: `La somme des pourcentages fait ${(sumBp / 100).toFixed(
          2
        )} % (écart de ${diffPct} % par rapport à 100 %).`,
        splits: [],
        residualCents: 0,
        residualRule: "",
      };
    }
    const positive = entries.filter((e) => e.weightInt > 0);
    return {
      valid: true,
      ...allocateByLargestRemainder(total, positive, payerMemberId),
    };
  }

  if (mode === "exact") {
    const splits = [];
    let sumCents = 0;
    for (const p of active) {
      const c =
        typeof p.value === "number" && Number.isInteger(p.value) && p.isCents
          ? p.value
          : parseAmountToCents(p.value ?? 0);
      if (c < 0) {
        return {
          valid: false,
          error: "Les montants fixes ne peuvent pas être négatifs.",
          splits: [],
          residualCents: 0,
          residualRule: "",
        };
      }
      sumCents += c;
      if (c > 0) {
        splits.push({
          member_id: p.memberId,
          share_cents: c,
          split_value: c / 100,
        });
      }
    }
    if (sumCents !== total) {
      const delta = total - sumCents;
      return {
        valid: false,
        error:
          delta > 0
            ? `Il reste ${formatCents(delta, "")} à répartir.`
            : `Dépassement de ${formatCents(Math.abs(delta), "")} sur le total.`,
        splits: [],
        residualCents: 0,
        residualRule: "",
      };
    }
    return {
      valid: true,
      splits,
      residualCents: 0,
      residualRule: "Montants fixes exacts au centime près",
    };
  }

  return {
    valid: false,
    error: `Mode de répartition inconnu : ${mode}`,
    splits: [],
    residualCents: 0,
    residualRule: "",
  };
}

/**
 * Calcule les soldes complets par membre (payé, part due, remboursements faits/reçus, solde net)
 * entièrement en centimes entiers.
 *
 * Invariant : sum(netCents) === 0 (tant que chaque dépense a sum(splits) === amount_group_cents).
 */
export function computeMemberBalances(members, expenses, splits, settlements) {
  const byMember = new Map();
  for (const m of members || []) {
    byMember.set(m.id, {
      memberId: m.id,
      displayName: m.display_name,
      color: m.color || "#6ea8fe",
      role: m.role,
      userId: m.user_id || null,
      initialGrantCents: Math.trunc(Number(m.initial_grant_cents) || 0),
      paidExpensesCents: 0,
      owedExpensesCents: 0,
      settlementsPaidCents: 0,
      settlementsReceivedCents: 0,
      netCents: 0,
      remainingGrantCents: Math.trunc(Number(m.initial_grant_cents) || 0),
    });
  }

  const splitsByExpense = new Map();
  for (const s of splits || []) {
    if (!splitsByExpense.has(s.expense_id)) {
      splitsByExpense.set(s.expense_id, []);
    }
    splitsByExpense.get(s.expense_id).push(s);
  }

  for (const exp of expenses || []) {
    const amt = Math.trunc(Number(exp.amount_group_cents) || 0);
    const payer = byMember.get(exp.payer_member_id);
    if (payer) {
      payer.paidExpensesCents += amt;
    }
    const expSplits = splitsByExpense.get(exp.id) || [];
    for (const sp of expSplits) {
      const target = byMember.get(sp.member_id);
      if (target) {
        target.owedExpensesCents += Math.trunc(Number(sp.share_cents) || 0);
      }
    }
  }

  for (const st of settlements || []) {
    const amt = Math.trunc(Number(st.amount_cents) || 0);
    const from = byMember.get(st.from_member_id);
    const to = byMember.get(st.to_member_id);
    if (from) from.settlementsPaidCents += amt;
    if (to) to.settlementsReceivedCents += amt;
  }

  const list = [];
  for (const b of byMember.values()) {
    b.netCents =
      b.paidExpensesCents -
      b.owedExpensesCents +
      b.settlementsPaidCents -
      b.settlementsReceivedCents;
    // Ce que le membre a réellement déboursé de sa poche (dépenses payées + virements faits - virements reçus)
    b.netCashOutCents =
      b.paidExpensesCents +
      b.settlementsPaidCents -
      b.settlementsReceivedCents;
    b.remainingGrantCents = b.initialGrantCents - b.owedExpensesCents;
    list.push(b);
  }
  return list;
}

/**
 * Calcule un plan de remboursements minimal (qui vire à qui) en centimes entiers.
 * Étape 1 : Appariement exact (si un débiteur doit exactement ce qu'un créancier attend -> 1 virement).
 * Étape 2 : Appariement glouton trié (plus gros débiteur vers plus gros créancier).
 *
 * @param {Array<{ memberId: string, displayName: string, netCents: number }>} balances
 * @returns {Array<{ fromMemberId: string, fromName: string, toMemberId: string, toName: string, amountCents: number }>}
 */
export function computeMinimalSettlements(balances) {
  const debtors = [];
  const creditors = [];

  for (const b of balances || []) {
    const net = Math.trunc(b.netCents || 0);
    if (net < 0) {
      debtors.push({
        memberId: b.memberId,
        displayName: b.displayName,
        amount: -net,
      });
    } else if (net > 0) {
      creditors.push({
        memberId: b.memberId,
        displayName: b.displayName,
        amount: net,
      });
    }
  }

  const transfers = [];

  // Étape 1 : Appariement exact 1-pour-1 pour minimiser le nombre de transactions
  debtors.sort(
    (a, b) => b.amount - a.amount || a.memberId.localeCompare(b.memberId)
  );
  creditors.sort(
    (a, b) => b.amount - a.amount || a.memberId.localeCompare(b.memberId)
  );

  for (const d of debtors) {
    if (d.amount === 0) continue;
    const exactIdx = creditors.findIndex((c) => c.amount === d.amount);
    if (exactIdx !== -1) {
      const c = creditors[exactIdx];
      transfers.push({
        fromMemberId: d.memberId,
        fromName: d.displayName,
        toMemberId: c.memberId,
        toName: c.displayName,
        amountCents: d.amount,
      });
      d.amount = 0;
      c.amount = 0;
    }
  }

  // Étape 2 : Glouton trié sur les soldes restants
  const remDebtors = debtors.filter((d) => d.amount > 0);
  const remCreditors = creditors.filter((c) => c.amount > 0);

  while (remDebtors.length > 0 && remCreditors.length > 0) {
    remDebtors.sort(
      (a, b) => b.amount - a.amount || a.memberId.localeCompare(b.memberId)
    );
    remCreditors.sort(
      (a, b) => b.amount - a.amount || a.memberId.localeCompare(b.memberId)
    );

    const d = remDebtors[0];
    const c = remCreditors[0];
    const pay = Math.min(d.amount, c.amount);

    if (pay > 0) {
      transfers.push({
        fromMemberId: d.memberId,
        fromName: d.displayName,
        toMemberId: c.memberId,
        toName: c.displayName,
        amountCents: pay,
      });
      d.amount -= pay;
      c.amount -= pay;
    }

    if (d.amount === 0) remDebtors.shift();
    if (c.amount === 0) remCreditors.shift();
  }

  return transfers;
}

/**
 * Calcule l'état des budgets / enveloppes par catégorie avec alertes.
 */
export function computeCategoryBudgets(categories, expenses) {
  const spentByCat = new Map();
  for (const e of expenses || []) {
    const cid = e.category_id || "__uncategorized__";
    spentByCat.set(
      cid,
      (spentByCat.get(cid) || 0) + Math.trunc(Number(e.amount_group_cents) || 0)
    );
  }

  return (categories || []).map((cat) => {
    const budgetCents = Math.trunc(Number(cat.budget_cents) || 0);
    const spentCents = spentByCat.get(cat.id) || 0;
    const threshold = Number(cat.alert_threshold_pct) || 80;
    const pctRaw =
      budgetCents > 0 ? Math.round((spentCents * 100) / budgetCents) : 0;
    const remainingCents = budgetCents - spentCents;

    let status = "neutral";
    if (budgetCents > 0) {
      if (spentCents > budgetCents) status = "over";
      else if (pctRaw >= threshold) status = "warn";
      else status = "ok";
    }

    return {
      ...cat,
      budgetCents,
      spentCents,
      remainingCents,
      pctRaw,
      pctBar: Math.min(100, pctRaw),
      threshold,
      status,
    };
  });
}

/**
 * Calcule la prochaine date d'échéance d'une dépense récurrente (sans dérive de fuseau horaire).
 * @param {string} isoDate YYYY-MM-DD
 * @param {'weekly'|'monthly'|'yearly'} frequency
 * @returns {string} YYYY-MM-DD
 */
export function advanceRecurringDate(isoDate, frequency) {
  const [y, m, d] = isoDate.split("-").map(Number);
  if (frequency === "weekly") {
    const dt = new Date(Date.UTC(y, m - 1, d + 7));
    return dt.toISOString().slice(0, 10);
  }
  if (frequency === "monthly") {
    const targetMonth = m; // 1-indexed next month (m-1 + 1)
    const targetYear = y + Math.floor(targetMonth / 12);
    const normMonth = targetMonth % 12; // 0..11
    const lastDayOfMonth = new Date(
      Date.UTC(targetYear, normMonth + 1, 0)
    ).getUTCDate();
    const clampedDay = Math.min(d, lastDayOfMonth);
    const dt = new Date(Date.UTC(targetYear, normMonth, clampedDay));
    return dt.toISOString().slice(0, 10);
  }
  if (frequency === "yearly") {
    const targetYear = y + 1;
    const lastDayOfMonth = new Date(
      Date.UTC(targetYear, m, 0)
    ).getUTCDate();
    const clampedDay = Math.min(d, lastDayOfMonth);
    const dt = new Date(Date.UTC(targetYear, m - 1, clampedDay));
    return dt.toISOString().slice(0, 10);
  }
  return isoDate;
}

/**
 * Liste les occurrences échues jusqu'à `asOfDate` (inclus) pour une règle récurrente.
 */
export function getDueOccurrences(rule, asOfDate = getLocalISODate()) {
  if (!rule || !rule.is_active || !rule.next_due_date) return [];
  const dates = [];
  let cursor = rule.next_due_date;
  let guard = 0;
  while (cursor <= asOfDate && guard < 24) {
    if (rule.end_date && cursor > rule.end_date) break;
    dates.push(cursor);
    cursor = advanceRecurringDate(cursor, rule.frequency);
    guard += 1;
  }
  return dates;
}

/**
 * Calcule le taux de change implicite figé (1 origCurrency -> groupCurrency)
 * à partir du montant d'origine et du montant réel débité en devise du groupe (6 décimales).
 * Exemple : 229.60 EUR payés -> 218.35 CHF débités => 21835 / 22960 = 0.951002.
 */
export function computeImpliedFxRate(origCents, groupCents) {
  const orig = Math.abs(Math.trunc(Number(origCents) || 0));
  const grp = Math.abs(Math.trunc(Number(groupCents) || 0));
  if (orig <= 0 || grp <= 0) return 1;
  return Number((grp / orig).toFixed(6));
}

/**
 * Détermine le montant principal et la ligne de référence à afficher pour une dépense.
 * Règle universelle et instinctive :
 * - Affichée dans la devise dans laquelle elle a été PAYÉE (`dispCur === origCur`) -> montant exact, sans `≈`.
 * - Affichée dans une autre devise (`dispCur !== origCur`) -> préfixé `≈` + rappel explicite `Payé X [devise d'origine]`.
 */
export function getExpenseDisplayAmounts(exp, baseCurrency, displayCurrency, displayFxRate = 0.932) {
  const baseCur = (baseCurrency || "CHF").toUpperCase();
  const dispCur = (displayCurrency || baseCur).toUpperCase();
  const origCur = (exp.orig_currency || baseCur).toUpperCase();
  const groupCents = Math.trunc(Number(exp.amount_group_cents) || 0);
  const origCents = Math.trunc(Number(exp.amount_orig_cents) || groupCents);
  const fxRate = Number(exp.fx_rate) > 0 ? Number(exp.fx_rate) : 1;

  // Cas 1 : affichage dans la devise réellement payée -> montant exact (zéro ≈, zéro double conversion)
  if (dispCur === origCur) {
    return {
      primaryCents: origCents,
      primaryCurrency: origCur,
      secondaryCents: origCur !== baseCur ? groupCents : null,
      secondaryCurrency: origCur !== baseCur ? baseCur : null,
      fixedRate: origCur !== baseCur ? fxRate : null,
      usesDisplayEstimate: false,
      isConvertedFromOrig: false,
    };
  }

  // Cas 2 : affichage dans la devise de base du groupe (différente de la devise payée)
  // Ex. payé en CHF dans un groupe EUR (ou payé en EUR dans un groupe CHF) -> ≈ + "Payé X origCur · taux"
  if (dispCur === baseCur) {
    return {
      primaryCents: groupCents,
      primaryCurrency: baseCur,
      secondaryCents: origCents,
      secondaryCurrency: origCur,
      fixedRate: fxRate,
      usesDisplayEstimate: false,
      isConvertedFromOrig: true,
    };
  }

  // Cas 3 : affichage dans une devise autre que baseCur et origCur -> conversion d'affichage indicative + "Payé X origCur"
  return {
    primaryCents: convertDisplayCents(groupCents, baseCur, dispCur, displayFxRate),
    primaryCurrency: dispCur,
    secondaryCents: origCents,
    secondaryCurrency: origCur,
    fixedRate: origCur !== baseCur ? fxRate : null,
    usesDisplayEstimate: true,
    isConvertedFromOrig: true,
  };
}

const CAT_FX_TAG_RE = /\s*\[fx:([A-Z]{3}):(\d+)\]\s*/;
const CAT_NO_BUDGET_TAG_RE = /\s*\[no-budget\]\s*/;

/**
 * Lit les métadonnées de budget d'une catégorie (encodées sans migration SQL dans `hint` :
 * `[fx:CHF:558000]` pour la devise/plafond fixe, `[no-budget]` si exclue du budget général).
 * Rétro-compatible à 100 % : par défaut, toute catégorie est incluse dans le budget général.
 */
export function parseCategoryBudgetMeta(cat, baseCurrency = "CHF") {
  const baseCur = (baseCurrency || "CHF").toUpperCase();
  const rawHint = String(cat?.hint || "");
  const excludeFromGlobalBudget = CAT_NO_BUDGET_TAG_RE.test(rawHint);
  const withoutFlag = rawHint.replace(CAT_NO_BUDGET_TAG_RE, " ");
  const match = withoutFlag.match(CAT_FX_TAG_RE);
  if (match) {
    const currency = match[1].toUpperCase();
    const amountCents = Math.max(0, parseInt(match[2], 10) || 0);
    const cleanHint = withoutFlag.replace(CAT_FX_TAG_RE, " ").trim();
    return {
      currency,
      amountCents,
      cleanHint,
      hasFixedCurrency: true,
      excludeFromGlobalBudget,
    };
  }
  return {
    currency: baseCur,
    amountCents: Math.max(0, Math.trunc(Number(cat?.budget_cents) || 0)),
    cleanHint: withoutFlag.trim(),
    hasFixedCurrency: false,
    excludeFromGlobalBudget,
  };
}

/**
 * Encode la devise fixe, le montant exact et l'option hors-budget d'une catégorie dans `hint`
 * tout en préservant l'éventuel texte existant.
 */
export function encodeCategoryBudgetMeta(
  rawHint,
  currency,
  amountCents,
  { excludeFromGlobalBudget = false } = {}
) {
  const clean = String(rawHint || "")
    .replace(CAT_NO_BUDGET_TAG_RE, " ")
    .replace(CAT_FX_TAG_RE, " ")
    .trim();
  const cur = (currency || "CHF").toUpperCase();
  const cents = Math.max(0, Math.trunc(Number(amountCents) || 0));
  const parts = [];
  if (clean) parts.push(clean);
  parts.push(`[fx:${cur}:${cents}]`);
  if (excludeFromGlobalBudget) parts.push("[no-budget]");
  return parts.join(" ");
}

/**
 * Sépare les dépenses incluses dans le budget général des dépenses personnelles/hors-budget.
 */
export function computeBudgetTrackedTotals(categories = [], expenses = [], baseCurrency = "CHF") {
  const excludedIds = new Set();
  for (const c of categories) {
    if (parseCategoryBudgetMeta(c, baseCurrency).excludeFromGlobalBudget) {
      excludedIds.add(c.id);
    }
  }
  let includedSpentCents = 0;
  let excludedSpentCents = 0;
  let totalSpentCents = 0;
  for (const e of expenses) {
    const amt = Math.trunc(Number(e.amount_group_cents) || 0);
    totalSpentCents += amt;
    if (e.category_id && excludedIds.has(e.category_id)) {
      excludedSpentCents += amt;
    } else {
      includedSpentCents += amt;
    }
  }
  return {
    includedSpentCents,
    excludedSpentCents,
    totalSpentCents,
    excludedCategoryIds: excludedIds,
  };
}

/**
 * Calcule les montants d'affichage (dépensé, plafond, reste) et les drapeaux `≈` d'une catégorie :
 * - Plafond : sans `≈` si la devise fixe de la catégorie === devise d'affichage, sinon `≈` + rappel du plafond fixe.
 * - Dépensé : sans `≈` si 0 ou si toutes les dépenses de cette catégorie ont été payées dans la devise d'affichage, sinon `≈`.
 */
export function computeCategoryDisplay(
  catBudget,
  catExpenses,
  baseCurrency = "CHF",
  displayCurrency = "CHF",
  displayFxRate = 0.932
) {
  const baseCur = (baseCurrency || "CHF").toUpperCase();
  const dispCur = (displayCurrency || baseCur).toUpperCase();
  const meta = parseCategoryBudgetMeta(catBudget, baseCur);

  // Plafond
  const hasCap = meta.amountCents > 0;
  let capDisplayCents = 0;
  let capIsApprox = false;
  if (hasCap) {
    if (meta.currency === dispCur) {
      capDisplayCents = meta.amountCents;
      capIsApprox = false;
    } else {
      capDisplayCents = convertDisplayCents(meta.amountCents, meta.currency, dispCur, displayFxRate);
      capIsApprox = true;
    }
  }

  // Dépensé
  const list = catExpenses || [];
  let spentDisplayCents = 0;
  let spentIsApprox = false;
  if (list.length > 0) {
    const allInDispCur = list.every(
      (e) => (e.orig_currency || baseCur).toUpperCase() === dispCur
    );
    if (allInDispCur) {
      spentDisplayCents = list.reduce(
        (s, e) => s + Math.trunc(Number(e.amount_orig_cents) || 0),
        0
      );
      spentIsApprox = false;
    } else {
      spentDisplayCents = convertDisplayCents(catBudget.spentCents, baseCur, dispCur, displayFxRate);
      spentIsApprox = true;
    }
  }

  const remainingDisplayCents = hasCap ? capDisplayCents - spentDisplayCents : 0;
  const remainingIsApprox = hasCap ? capIsApprox || spentIsApprox : false;

  return {
    capCurrency: meta.currency,
    capFixedCents: meta.amountCents,
    capDisplayCents,
    capIsApprox,
    spentDisplayCents,
    spentIsApprox,
    remainingDisplayCents,
    remainingIsApprox,
    cleanHint: meta.cleanHint,
    excludeFromGlobalBudget: meta.excludeFromGlobalBudget,
  };
}

/**
 * Convertit un montant d'affichage entre CHF et EUR (ou toute devise supportée)
 * en centimes entiers, sans jamais modifier les montants stockés en base.
 * @param {number} cents
 * @param {string} baseCurrency
 * @param {string} displayCurrency
 * @param {number} eurToChfRate taux de référence (1 EUR = X CHF)
 */
export function convertDisplayCents(
  cents,
  baseCurrency,
  displayCurrency,
  eurToChfRate = 0.932
) {
  const from = (baseCurrency || "CHF").toUpperCase();
  const to = (displayCurrency || from).toUpperCase();
  if (from === to) return Math.trunc(Number(cents) || 0);
  const rate = Number(eurToChfRate) > 0 ? Number(eurToChfRate) : 0.932;
  if (from === "EUR" && to === "CHF") {
    return convertToGroupCents(cents, rate, "EUR", "CHF");
  }
  if (from === "CHF" && to === "EUR") {
    return convertToGroupCents(cents, Number((1 / rate).toFixed(6)), "CHF", "EUR");
  }
  return Math.trunc(Number(cents) || 0);
}

/**
 * Calcule l'état du budget général (plafond total du groupe).
 */
export function computeGlobalBudgetStatus(globalBudgetCents, totalSpentCents, thresholdPct = 80) {
  const cap = Math.max(0, Math.trunc(Number(globalBudgetCents) || 0));
  const spent = Math.max(0, Math.trunc(Number(totalSpentCents) || 0));
  const remainingCents = cap - spent;
  const pctRaw = cap > 0 ? Math.round((spent * 100) / cap) : 0;

  let status = "neutral";
  if (cap > 0) {
    if (spent > cap) status = "over";
    else if (pctRaw >= thresholdPct) status = "warn";
    else status = "ok";
  }

  return {
    capCents: cap,
    spentCents: spent,
    remainingCents,
    pctRaw,
    pctBar: Math.min(100, pctRaw),
    status,
  };
}

/**
 * Filtre et trie les dépenses avec séparation stricte :
 * - Filtre Personne(s) indépendant (multi-sélection de member_id sur le payeur)
 * - Filtre Catégorie indépendant (category_id ou "__none__")
 * - Recherche texte libre + tri
 */
export function filterExpenses({
  expenses = [],
  selectedMemberIds = [],
  selectedCategoryId = "all",
  searchQuery = "",
  sortBy = "date_desc",
  memberById = new Map(),
  categoryById = new Map(),
}) {
  const memberSet = new Set(selectedMemberIds);
  const q = String(searchQuery || "").trim().toLowerCase();

  let list = expenses.filter((exp) => {
    if (memberSet.size > 0 && !memberSet.has(exp.payer_member_id)) {
      return false;
    }
    if (selectedCategoryId && selectedCategoryId !== "all") {
      if (selectedCategoryId === "__none__") {
        if (exp.category_id) return false;
      } else if (exp.category_id !== selectedCategoryId) {
        return false;
      }
    }
    if (q) {
      const cat = categoryById.get(exp.category_id);
      const payer = memberById.get(exp.payer_member_id);
      const hay = [
        exp.title,
        exp.notes,
        exp.orig_currency,
        cat?.label,
        cat?.short_label,
        payer?.display_name,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  list = [...list].sort((a, b) => {
    if (sortBy === "date_asc") {
      return String(a.expense_date).localeCompare(String(b.expense_date));
    }
    if (sortBy === "amount_desc") {
      return Number(b.amount_group_cents) - Number(a.amount_group_cents);
    }
    if (sortBy === "amount_asc") {
      return Number(a.amount_group_cents) - Number(b.amount_group_cents);
    }
    return (
      String(b.expense_date).localeCompare(String(a.expense_date)) ||
      String(b.created_at || "").localeCompare(String(a.created_at || ""))
    );
  });

  const subtotalCents = list.reduce(
    (sum, e) => sum + Math.trunc(Number(e.amount_group_cents) || 0),
    0
  );

  return { items: list, subtotalCents };
}

