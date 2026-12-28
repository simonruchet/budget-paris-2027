// Mock minimal localStorage pour JavaScriptCore
const _store = new Map();
globalThis.localStorage = {
  getItem: (k) => (_store.has(k) ? _store.get(k) : null),
  setItem: (k, v) => _store.set(k, String(v)),
  removeItem: (k) => _store.delete(k),
  clear: () => _store.clear(),
};

import {
  isNetworkError,
  saveGroupSnapshot,
  loadGroupSnapshot,
  getOutbox,
  enqueueOperation,
  applyOutboxToSnapshot,
  replayOutbox,
} from "../js/offline-queue.js";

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

const groupId = "g-1";
const baseSnapshot = {
  group: { id: groupId, name: "Paris 2027", base_currency: "CHF", global_budget_cents: 500000 },
  members: [
    { id: "m1", display_name: "Simon", color: "#6ea8fe", role: "admin", initial_grant_cents: 470000 },
    { id: "m2", display_name: "Jade", color: "#f472b6", role: "member", initial_grant_cents: 470000 },
  ],
  categories: [
    { id: "c1", label: "Courses", short_label: "Courses", color: "#34d399", budget_cents: 40000, alert_threshold_pct: 80 },
  ],
  expenses: [],
  splits: [],
  settlements: [],
  recurring: [],
  auditLogs: [],
};

// 1. Cache snapshot round-trip
saveGroupSnapshot(groupId, baseSnapshot);
assertEq(loadGroupSnapshot(groupId).group.name, "Paris 2027", "Snapshot cache roundtrip");

// 2. Network error detection
assertEq(isNetworkError(new Error("TypeError: Failed to fetch")), true, "Detects Failed to fetch");
assertEq(isNetworkError(new Error("FORBIDDEN: Lecture seule")), false, "Does not misclassify RLS FORBIDDEN as network");

// 3. Offline create expense + edit same offline expense (coalescing)
const op1 = enqueueOperation({
  groupId,
  type: "expense_save",
  payload: {
    groupId,
    title: "Baguette",
    categoryId: "c1",
    payerMemberId: "m2",
    expenseDate: "2027-01-05",
    amountOrigCents: 300,
    origCurrency: "EUR",
    fxRate: 0.932,
    amountGroupCents: 280,
    splitMode: "equal",
    splits: [
      { member_id: "m1", share_cents: 140, split_value: 1 },
      { member_id: "m2", share_cents: 140, split_value: 1 },
    ],
  },
});
enqueueOperation({
  groupId,
  type: "expense_save",
  payload: {
    groupId,
    expenseId: op1.localId,
    title: "Baguette & croissants",
    categoryId: "c1",
    payerMemberId: "m2",
    expenseDate: "2027-01-05",
    amountOrigCents: 600,
    origCurrency: "EUR",
    fxRate: 0.932,
    amountGroupCents: 559,
    splitMode: "equal",
    splits: [
      { member_id: "m1", share_cents: 280, split_value: 1 },
      { member_id: "m2", share_cents: 279, split_value: 1 },
    ],
  },
});
assertEq(getOutbox(groupId).length, 1, "Offline create+edit coalesced into 1 op");

// 4. Offline create category, settlement, member color & global budget
enqueueOperation({
  groupId,
  type: "category_save",
  payload: { cat: { label: "Sorties", short_label: "Sorties", color: "#fbbf24", budget_cents: 25000 } },
});
enqueueOperation({
  groupId,
  type: "settlement_create",
  payload: { groupId, fromMemberId: "m1", toMemberId: "m2", amountCents: 280, settlementDate: "2027-01-06", note: "TWINT" },
});
enqueueOperation({
  groupId,
  type: "member_profile",
  payload: { memberId: "m2", displayName: "Jade", color: "#ec4899", initialGrantCents: 480000 },
});
enqueueOperation({
  groupId,
  type: "global_budget",
  payload: { globalBudgetCents: 600000 },
});

const projected = applyOutboxToSnapshot(baseSnapshot, groupId);
assertEq(projected.expenses.length, 1, "Projected offline expense visible");
assertEq(projected.expenses[0].title, "Baguette & croissants", "Coalesced expense title visible");
assertEq(projected.expenses[0]._pending, true, "Pending flag set on offline expense");
assertEq(projected.categories.length, 2, "Projected offline category visible");
assertEq(projected.settlements.length, 1, "Projected offline settlement visible");
assertEq(projected.members[1].color, "#ec4899", "Projected offline member color visible");
assertEq(projected.group.global_budget_cents, 600000, "Projected offline global budget visible");

// 5. Offline create + immediate delete cancels cleanly
const tempOp = enqueueOperation({
  groupId,
  type: "expense_save",
  payload: { groupId, title: "Erreur", amountGroupCents: 100, splits: [] },
});
enqueueOperation({
  groupId,
  type: "expense_delete",
  payload: { expenseId: tempOp.localId },
});
assertEq(getOutbox(groupId).length, 5, "Offline create+delete cancelled cleanly");

// 6. Replay FIFO stops cleanly on network error without duplicating applied ops
let executed = [];
let callNum = 0;
replayOutbox(async (op) => {
  callNum++;
  if (callNum === 3) throw new Error("Failed to fetch");
  executed.push(op.type);
}, groupId).then((res1) => {
  assertEq(res1.applied, 2, "First 2 ops applied before network drop");
  assertEq(res1.remaining, 3, "Remaining 3 ops safely kept in outbox");

  // Second replay after Wi-Fi returns finishes the remaining 3 with zero duplicates!
  return replayOutbox(async (op) => {
    executed.push(op.type);
  }, groupId).then((res2) => {
    assertEq(res2.applied, 3, "Remaining 3 ops applied on reconnect");
    assertEq(res2.remaining, 0, "Outbox empty after full replay");
    assertEq(executed, ["expense_save", "category_save", "settlement_create", "member_profile", "global_budget"], "Exact FIFO order without duplicates");

    print(`Offline queue tests: ${passed} passed, ${failed} failed`);
    if (failed > 0) throw new Error(`${failed} test(s) failed`);
  });
});
