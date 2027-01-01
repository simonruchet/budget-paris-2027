import {
  parseAmountToCents,
  convertToGroupCents,
  convertDisplayCents,
  computeImpliedFxRate,
  getExpenseDisplayAmounts,
  parseCategoryBudgetMeta,
  encodeCategoryBudgetMeta,
  computeCategoryDisplay,
  computeBudgetTrackedTotals,
  formatCents,
  computeSplits,
  computeMemberBalances,
  computeMinimalSettlements,
  computeCategoryBudgets,
  computeGlobalBudgetStatus,
  filterExpenses,
  advanceRecurringDate,
  getDueOccurrences,
} from "../js/finance.js";

let passed = 0;
let failed = 0;

function assertEq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
  } else {
    failed++;
    print(`FAIL: ${label}\n  expected: ${e}\n  actual:   ${a}`);
  }
}

// 1. Parsing strict sans flottant
assertEq(parseAmountToCents("0.10") + parseAmountToCents("0.20"), 30, "0.10 + 0.20 === 30 cents exact");
assertEq(parseAmountToCents("1'234,56"), 123456, "Swiss apostrophe + comma");
assertEq(parseAmountToCents("19.995"), 2000, "Half-up rounding on 3rd decimal");
assertEq(parseAmountToCents("100"), 10000, "Whole integer string");
assertEq(parseAmountToCents("0.01"), 1, "1 cent");

// 2. Conversion multi-devises à taux figé
assertEq(convertToGroupCents(1000, 0.932, "EUR", "CHF"), 932, "10.00 EUR * 0.932 = 9.32 CHF");
assertEq(convertToGroupCents(10000, 0.9325, "EUR", "CHF"), 9325, "100.00 EUR * 0.9325 = 93.25 CHF");
assertEq(convertToGroupCents(333, 1, "CHF", "CHF"), 333, "Same currency identity");
assertEq(convertToGroupCents(1001, 0.932, "EUR", "CHF"), 933, "10.01 EUR * 0.932 = 9.32932 -> 933 cents");

// 3. Split égal avec centimes résiduels (payeur exempté en priorité)
const eq3 = computeSplits({
  totalCents: 1000,
  mode: "equal",
  participants: [{ memberId: "a" }, { memberId: "b" }, { memberId: "c" }],
  payerMemberId: "a",
});
assertEq(eq3.valid, true, "Equal 3-way valid");
assertEq(eq3.splits.reduce((s, x) => s + x.share_cents, 0), 1000, "Equal 3-way sum exact");
assertEq(eq3.splits, [
  { member_id: "a", share_cents: 333, split_value: 1 },
  { member_id: "b", share_cents: 334, split_value: 1 },
  { member_id: "c", share_cents: 333, split_value: 1 },
], "Residual cent goes to non-payer b first");

// 4. Split égal 2 personnes montant impair (10.01 CHF)
const eq2 = computeSplits({
  totalCents: 1001,
  mode: "equal",
  participants: [{ memberId: "simon" }, { memberId: "jade" }],
  payerMemberId: "simon",
});
assertEq(eq2.splits, [
  { member_id: "simon", share_cents: 500, split_value: 1 },
  { member_id: "jade", share_cents: 501, split_value: 1 },
], "10.01 split 50/50 paid by Simon: Simon 5.00, Jade 5.01");

// 5. Split pourcentages avec validation stricte 100%
const pctBad = computeSplits({
  totalCents: 10000,
  mode: "percentage",
  participants: [
    { memberId: "a", value: "60" },
    { memberId: "b", value: "39" },
  ],
});
assertEq(pctBad.valid, false, "Percentage sum != 100 rejected");

const pctGood = computeSplits({
  totalCents: 1000,
  mode: "percentage",
  participants: [
    { memberId: "a", value: "33.34" },
    { memberId: "b", value: "33.33" },
    { memberId: "c", value: "33.33" },
  ],
  payerMemberId: "a",
});
assertEq(pctGood.valid, true, "Percentage sum 100.00% accepted");
assertEq(pctGood.splits.reduce((s, x) => s + x.share_cents, 0), 1000, "Percentage sum exact");

// 6. Split pondéré + exclusion ponctuelle
const weights = computeSplits({
  totalCents: 10000,
  mode: "weights",
  participants: [
    { memberId: "a", included: true, value: "2" },
    { memberId: "b", included: true, value: "1" },
    { memberId: "c", included: false, value: "1" },
  ],
  payerMemberId: "a",
});
assertEq(weights.valid, true, "Weights with exclusion valid");
assertEq(weights.splits.length, 2, "Excluded member omitted");
assertEq(weights.splits.reduce((s, x) => s + x.share_cents, 0), 10000, "Weights sum exact");
assertEq(weights.splits[0].share_cents, 6667, "2/3 of 10000 has remainder 2/3 -> gets residual cent");
assertEq(weights.splits[1].share_cents, 3333, "1/3 of 10000 has remainder 1/3 -> 3333");

// 7. Montants fixes
const exact = computeSplits({
  totalCents: 5500,
  mode: "exact",
  participants: [
    { memberId: "a", value: "30.00" },
    { memberId: "b", value: "25.00" },
  ],
});
assertEq(exact.valid, true, "Exact split valid");
assertEq(exact.splits.reduce((s, x) => s + x.share_cents, 0), 5500, "Exact sum matches");

// 8. Payé par A, imputé à B ("single")
const single = computeSplits({
  totalCents: 4250,
  mode: "single",
  participants: [{ memberId: "a" }, { memberId: "b" }],
  payerMemberId: "a",
  singleTargetMemberId: "b",
});
assertEq(single.valid, true, "Single split valid");
assertEq(single.splits, [{ member_id: "b", share_cents: 4250, split_value: 100 }], "100% charged to B");

// 9. Soldes & minimisation des dettes (4 personnes + remboursement)
const members = [
  { id: "m1", display_name: "Simon", initial_grant_cents: 470000 },
  { id: "m2", display_name: "Jade", initial_grant_cents: 470000 },
  { id: "m3", display_name: "Léo", initial_grant_cents: 0 },
  { id: "m4", display_name: "Nina", initial_grant_cents: 0 },
];
const expenses = [
  { id: "e1", payer_member_id: "m1", amount_group_cents: 12000, category_id: "c1" }, // Simon paie 120, partagé à 4 -> 30 chacun
  { id: "e2", payer_member_id: "m2", amount_group_cents: 4000, category_id: "c1" },  // Jade paie 40, imputé à Léo
];
const splits = [
  { expense_id: "e1", member_id: "m1", share_cents: 3000 },
  { expense_id: "e1", member_id: "m2", share_cents: 3000 },
  { expense_id: "e1", member_id: "m3", share_cents: 3000 },
  { expense_id: "e1", member_id: "m4", share_cents: 3000 },
  { expense_id: "e2", member_id: "m3", share_cents: 4000 },
];
const balances = computeMemberBalances(members, expenses, splits, []);
assertEq(balances.reduce((s, b) => s + b.netCents, 0), 0, "Invariant: sum of net balances === 0");
// Net: m1=+9000, m2=+1000, m3=-7000, m4=-3000
const plan = computeMinimalSettlements(balances);
assertEq(plan.reduce((s, t) => s + t.amountCents, 0), 10000, "Total settled matches total credits");
assertEq(plan.length <= 3, true, "Minimal transfers <= N-1");

// Après application du plan, tous les soldes tombent à 0 exact
const settled = plan.map((t) => ({
  from_member_id: t.fromMemberId,
  to_member_id: t.toMemberId,
  amount_cents: t.amountCents,
}));
const afterBalances = computeMemberBalances(members, expenses, splits, settled);
assertEq(afterBalances.every((b) => b.netCents === 0), true, "All balances become exactly 0 after settlements");

// 10. Budgets & alertes
const cats = [
  { id: "c1", label: "Courses", budget_cents: 15000, alert_threshold_pct: 80 },
  { id: "c2", label: "Sorties", budget_cents: 10000, alert_threshold_pct: 80 },
];
const bud = computeCategoryBudgets(cats, expenses);
assertEq(bud[0].status, "over", "16000 / 15000 triggers over alert");
assertEq(bud[1].status, "ok", "0 / 10000 is ok");

// 11. Récurrences (fin de mois 31 janvier -> 28 février)
assertEq(advanceRecurringDate("2027-01-31", "monthly"), "2027-02-28", "Monthly clamps Jan 31 to Feb 28");
assertEq(advanceRecurringDate("2027-01-01", "weekly"), "2027-01-08", "Weekly +7 days");
assertEq(
  getDueOccurrences({ is_active: true, frequency: "monthly", next_due_date: "2027-01-01" }, "2027-03-05"),
  ["2027-01-01", "2027-02-01", "2027-03-01"],
  "Generates 3 due monthly occurrences"
);

// 12. Formatage
assertEq(formatCents(123456, "CHF"), "1'234.56 CHF", "Format CHF");
assertEq(formatCents(-505, "EUR"), "-5.05 €", "Format negative EUR");

// 13. Conversion d'affichage CHF <-> EUR (sans modifier les montants stockés)
assertEq(convertDisplayCents(10000, "EUR", "CHF", 0.932), 9320, "100.00 EUR -> 93.20 CHF display");
assertEq(convertDisplayCents(9320, "CHF", "EUR", 0.932), 10000, "93.20 CHF -> 100.00 EUR display");
assertEq(convertDisplayCents(5000, "CHF", "CHF", 0.932), 5000, "CHF -> CHF identity");

// 13b. Taux implicite exact & affichage sans double conversion (ex: 229.60 EUR payés -> 218.35 CHF débités)
assertEq(computeImpliedFxRate(22960, 21835), 0.951002, "Implied rate 218.35 CHF / 229.60 EUR = 0.951002");
assertEq(convertToGroupCents(22960, 0.951002, "EUR", "CHF"), 21835, "Round-trip 229.60 EUR * 0.951002 === 218.35 CHF exact");

const realEurExp = {
  amount_orig_cents: 22960,
  orig_currency: "EUR",
  fx_rate: 0.951002,
  amount_group_cents: 21835,
};
const dispInChf = getExpenseDisplayAmounts(realEurExp, "CHF", "CHF", 0.932);
assertEq(dispInChf.primaryCents, 21835, "Displayed in CHF -> exact debited 218.35 CHF");
assertEq(dispInChf.secondaryCents, 22960, "Secondary in CHF -> exact paid 229.60 EUR");

const dispInEur = getExpenseDisplayAmounts(realEurExp, "CHF", "EUR", 0.932);
assertEq(dispInEur.primaryCents, 22960, "Displayed in EUR -> exact paid 229.60 EUR (never 234.28 EUR!)");
assertEq(dispInEur.secondaryCents, 21835, "Secondary in EUR -> exact fixed 218.35 CHF");
assertEq(dispInEur.usesDisplayEstimate, false, "No display estimate when orig === displayCurrency");

const chfOnlyExp = {
  amount_orig_cents: 21835,
  orig_currency: "CHF",
  fx_rate: 1,
  amount_group_cents: 21835,
};
const chfViewedInEur = getExpenseDisplayAmounts(chfOnlyExp, "CHF", "EUR", 0.932);
assertEq(chfViewedInEur.primaryCents, 23428, "CHF-only expense displayed in EUR at 0.932 -> 234.28 EUR");
assertEq(chfViewedInEur.usesDisplayEstimate, true, "Marked as display estimate");
assertEq(chfViewedInEur.isConvertedFromOrig, true, "Marked as converted from orig currency");

// 13c. Règle universelle ≈ sur dépenses (même si le groupe a base_currency = EUR et dépense payée en CHF)
const airbnbInEurGroup = {
  amount_orig_cents: 170200,
  orig_currency: "CHF",
  fx_rate: 1.072961,
  amount_group_cents: 182618,
};
const airbnbInChfView = getExpenseDisplayAmounts(airbnbInEurGroup, "EUR", "CHF", 0.932);
assertEq(airbnbInChfView.primaryCents, 170200, "Airbnb paid in CHF shown in CHF -> exact 1702.00 CHF");
assertEq(airbnbInChfView.isConvertedFromOrig, false, "Airbnb paid in CHF shown in CHF -> NO ≈");
const airbnbInEurView = getExpenseDisplayAmounts(airbnbInEurGroup, "EUR", "EUR", 0.932);
assertEq(airbnbInEurView.primaryCents, 182618, "Airbnb paid in CHF shown in EUR -> 1826.18 EUR");
assertEq(airbnbInEurView.isConvertedFromOrig, true, "Airbnb paid in CHF shown in EUR -> HAS ≈ even when group base is EUR");

// 13d. Devise fixe par catégorie (Logement fixé en CHF dans un groupe EUR, Courses fixé en EUR dans un groupe CHF)
const logementHint = encodeCategoryBudgetMeta("Loyer", "CHF", 558000);
const parsedLog = parseCategoryBudgetMeta({ hint: logementHint, budget_cents: 598712 }, "EUR");
assertEq(parsedLog.currency, "CHF", "Logement fixed currency is CHF");
assertEq(parsedLog.amountCents, 558000, "Logement fixed cap is 5580.00 CHF");
assertEq(parsedLog.cleanHint, "Loyer", "Clean hint preserved");

const logBudget = { id: "c1", hint: logementHint, budget_cents: 598712, spentCents: 182618 };
const logInChf = computeCategoryDisplay(logBudget, [airbnbInEurGroup], "EUR", "CHF", 0.932);
assertEq(logInChf.spentDisplayCents, 170200, "Logement spent in CHF -> exact 1702.00 CHF");
assertEq(logInChf.spentIsApprox, false, "Logement spent in CHF -> NO ≈");
assertEq(logInChf.capDisplayCents, 558000, "Logement cap in CHF -> exact 5580 CHF");
assertEq(logInChf.capIsApprox, false, "Logement cap in CHF -> NO ≈");

const logInEur = computeCategoryDisplay(logBudget, [airbnbInEurGroup], "EUR", "EUR", 0.932);
assertEq(logInEur.spentDisplayCents, 182618, "Logement spent in EUR -> 1826.18 EUR");
assertEq(logInEur.spentIsApprox, true, "Logement spent in EUR -> HAS ≈ (paid in CHF)");
assertEq(logInEur.capIsApprox, true, "Logement cap in EUR -> HAS ≈ (budget fixed in CHF)");

const coursesHint = encodeCategoryBudgetMeta("", "EUR", 40000);
const coursesExp = { amount_orig_cents: 9550, orig_currency: "EUR", amount_group_cents: 8901 };
const coursesBudget = { id: "c2", hint: coursesHint, budget_cents: 37280, spentCents: 8901 };
const coursesInEur = computeCategoryDisplay(coursesBudget, [coursesExp], "CHF", "EUR", 0.932);
assertEq(coursesInEur.spentDisplayCents, 9550, "Courses spent in EUR -> exact 95.50 EUR");
assertEq(coursesInEur.spentIsApprox, false, "Courses spent in EUR -> NO ≈");
assertEq(coursesInEur.capDisplayCents, 40000, "Courses cap in EUR -> exact 400 EUR");
assertEq(coursesInEur.capIsApprox, false, "Courses cap in EUR -> NO ≈");
const coursesInChf = computeCategoryDisplay(coursesBudget, [coursesExp], "CHF", "CHF", 0.932);
assertEq(coursesInChf.spentIsApprox, true, "Courses spent in CHF -> HAS ≈ (paid in EUR)");
assertEq(coursesInChf.capIsApprox, true, "Courses cap in CHF -> HAS ≈ (budget fixed in EUR)");

// 13e. Catégorie exclue du budget général (ex. Dépenses Simon / argent de poche)
const persoHint = encodeCategoryBudgetMeta("", "CHF", 0, { excludeFromGlobalBudget: true });
const parsedPerso = parseCategoryBudgetMeta({ hint: persoHint, budget_cents: 0 }, "CHF");
assertEq(parsedPerso.excludeFromGlobalBudget, true, "Perso category flagged excludeFromGlobalBudget");
const parsedDefault = parseCategoryBudgetMeta({ hint: logementHint, budget_cents: 558000 }, "CHF");
assertEq(parsedDefault.excludeFromGlobalBudget, false, "Standard category included by default");

const trackedRes = computeBudgetTrackedTotals(
  [
    { id: "c-log", hint: logementHint },
    { id: "c-perso", hint: persoHint },
  ],
  [
    { id: "e1", category_id: "c-log", amount_group_cents: 100000 },
    { id: "e2", category_id: "c-perso", amount_group_cents: 25000 },
    { id: "e3", category_id: null, amount_group_cents: 5000 },
  ],
  "CHF"
);
assertEq(trackedRes.includedSpentCents, 105000, "Global budget includes standard + uncategorized (1050.00)");
assertEq(trackedRes.excludedSpentCents, 25000, "Personal category tracked separately as excluded (250.00)");
assertEq(trackedRes.totalSpentCents, 130000, "Total spent remains 1300.00");

// 14. Budget général (ok / warn / over / neutral)
assertEq(computeGlobalBudgetStatus(100000, 50000).status, "ok", "Global budget 50% ok");
assertEq(computeGlobalBudgetStatus(100000, 85000).status, "warn", "Global budget 85% warn");
assertEq(computeGlobalBudgetStatus(100000, 105000).status, "over", "Global budget 105% over");
assertEq(computeGlobalBudgetStatus(100000, 105000).remainingCents, -5000, "Global budget remaining -50.00");
assertEq(computeGlobalBudgetStatus(0, 25000).status, "neutral", "No cap -> neutral");

// 15. Filtres strictement séparés Personne(s) × Catégorie
const sampleExps = [
  { id: "x1", title: "Loyer", payer_member_id: "simon", category_id: "logement", expense_date: "2027-01-01", amount_group_cents: 200000 },
  { id: "x2", title: "Courses", payer_member_id: "jade", category_id: "nourriture", expense_date: "2027-01-02", amount_group_cents: 5500 },
  { id: "x3", title: "Resto", payer_member_id: "simon", category_id: "nourriture", expense_date: "2027-01-03", amount_group_cents: 4500 },
  { id: "x4", title: "Concert", payer_member_id: "leo", category_id: "sorties", expense_date: "2027-01-04", amount_group_cents: 3000 },
];

const fJade = filterExpenses({ expenses: sampleExps, selectedMemberIds: ["jade"], selectedCategoryId: "all" });
assertEq(fJade.items.map((e) => e.id), ["x2"], "Filter person Jade only");
assertEq(fJade.subtotalCents, 5500, "Subtotal Jade only");

const fBoth = filterExpenses({ expenses: sampleExps, selectedMemberIds: ["simon", "jade"], selectedCategoryId: "all" });
assertEq(fBoth.items.length, 3, "Filter Simon + Jade excludes Leo");

const fBothFood = filterExpenses({ expenses: sampleExps, selectedMemberIds: ["simon", "jade"], selectedCategoryId: "nourriture" });
assertEq(fBothFood.items.map((e) => e.id), ["x3", "x2"], "Combined (Simon + Jade) x Nourriture");
assertEq(fBothFood.subtotalCents, 10000, "Subtotal combined exact 100.00");

const fSimonFood = filterExpenses({ expenses: sampleExps, selectedMemberIds: ["simon"], selectedCategoryId: "nourriture" });
assertEq(fSimonFood.items.map((e) => e.id), ["x3"], "Combined Simon x Nourriture");

const fCatOnly = filterExpenses({ expenses: sampleExps, selectedMemberIds: [], selectedCategoryId: "logement" });
assertEq(fCatOnly.items.map((e) => e.id), ["x1"], "Category Logement only");

print(`Finance tests: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  throw new Error(`${failed} test(s) failed`);
}
