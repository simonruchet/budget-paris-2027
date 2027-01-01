import {
  CURRENCIES,
  PROFILE_COLORS,
  CATEGORY_COLORS,
  SPLIT_MODE_LABELS,
  FREQUENCY_LABELS,
  getSuggestedFxRate,
} from "./config.js";
import {
  parseAmountToCents,
  convertToGroupCents,
  convertDisplayCents,
  computeImpliedFxRate,
  parseCategoryBudgetMeta,
  encodeCategoryBudgetMeta,
  computeCategoryDisplay,
  computeCategoryBudgets,
  filterExpenses,
  formatCents,
  getLocalISODate,
  computeSplits,
} from "./finance.js";
import {
  escapeHtml,
  haptic,
  formatDateFR,
  compressReceiptFile,
  formatErrorMessage,
} from "./utils.js";

const modalRoot = () => document.getElementById("modalRoot");
const sheetPanel = () => document.getElementById("sheetPanel");
const modalTitle = () => document.getElementById("modalTitle");
const modalBody = () => document.getElementById("modalBody");

export function closeModal() {
  modalRoot().classList.add("hidden");
  sheetPanel().classList.remove("full-mobile");
  document.body.classList.remove("sheet-open");
  modalBody().innerHTML = "";
}

export function openModal(title, htmlContent, { fullMobile = false } = {}) {
  modalTitle().textContent = title;
  modalBody().innerHTML = htmlContent;
  sheetPanel().classList.toggle("full-mobile", fullMobile);
  modalRoot().classList.remove("hidden");
  document.body.classList.add("sheet-open");
}

/**
 * Fenêtre de confirmation explicite mobile-first (remplace les actions risquées silencieuses).
 */
export function openConfirmSheet({
  title = "Confirmer",
  message = "",
  note = "",
  confirmLabel = "Valider",
  cancelLabel = "Annuler",
  danger = false,
  onConfirm,
}) {
  const html = `
    <div class="form-stack">
      <p style="margin:0;font-size:0.93rem;line-height:1.45;color:var(--text)">${escapeHtml(
        message
      ).replace(/\n/g, "<br/>")}</p>
      ${
        note
          ? `<div class="banner ${danger ? "banner-error" : "banner-warn"}" style="margin:0">${escapeHtml(
              note
            )}</div>`
          : ""
      }
      <div class="btn-row" style="margin-top:6px">
        <button type="button" class="btn" style="flex:1" id="confirmSheetCancelBtn">${escapeHtml(
          cancelLabel
        )}</button>
        <button type="button" class="btn ${
          danger ? "btn-danger" : "btn-primary"
        }" style="flex:1" id="confirmSheetOkBtn">${escapeHtml(confirmLabel)}</button>
      </div>
    </div>
  `;
  openModal(title, html);
  document.getElementById("confirmSheetCancelBtn")?.addEventListener("click", () => {
    haptic(6);
    closeModal();
  });
  document.getElementById("confirmSheetOkBtn")?.addEventListener("click", async () => {
    const btn = document.getElementById("confirmSheetOkBtn");
    if (btn) btn.disabled = true;
    try {
      haptic(12);
      closeModal();
      if (onConfirm) await onConfirm();
    } catch (err) {
      if (btn) btn.disabled = false;
    }
  });
}

function renderColorPickerHtml(
  selectedColor,
  { allowAuto = false, idPrefix = "cp", palette = PROFILE_COLORS } = {}
) {
  const dots = palette
    .map(
      (hex) =>
        `<button type="button" class="color-dot-btn ${
          selectedColor?.toLowerCase() === hex.toLowerCase() ? "active" : ""
        }" data-color-pick="${hex}" style="background:${hex}" aria-label="Couleur ${hex}"></button>`
    )
    .join("");

  return `
    <div class="color-palette" id="${idPrefix}Palette">
      ${
        allowAuto
          ? `<button type="button" class="color-reset-btn ${
              !selectedColor ? "active" : ""
            }" data-color-pick="">Auto</button>`
          : ""
      }
      ${dots}
      <input type="color" class="color-native-input" id="${idPrefix}Custom" value="${escapeHtml(
    selectedColor || "#2cc7c1"
  )}" title="Autre couleur" />
    </div>
  `;
}

function bindColorPicker(idPrefix, initialColor, onChange) {
  let current = initialColor || "";
  const wrap = document.getElementById(`${idPrefix}Palette`);
  const native = document.getElementById(`${idPrefix}Custom`);
  if (!wrap) return () => current;

  const syncActive = () => {
    wrap.querySelectorAll("[data-color-pick]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.colorPick === current);
    });
  };

  wrap.querySelectorAll("[data-color-pick]").forEach((btn) => {
    btn.addEventListener("click", () => {
      haptic(8);
      current = btn.dataset.colorPick;
      if (current && native) native.value = current;
      syncActive();
      if (onChange) onChange(current);
    });
  });

  native?.addEventListener("input", (e) => {
    current = e.target.value;
    syncActive();
    if (onChange) onChange(current);
  });

  return () => current;
}

// ============================================================================
// TIROIR PLEIN ÉCRAN : AJOUTER / MODIFIER UNE DÉPENSE
// ============================================================================

export function openExpenseModal(app, existingExpense = null, { defaultCategoryId = null } = {}) {
  const { group, members, categories, splits } = app.data;
  const canWrite = app.canWrite();
  const isEdit = Boolean(existingExpense);
  const baseCur = group.base_currency || "CHF";
  const prefCur = app.displayCurrency || baseCur;

  const existingSplits = isEdit
    ? splits.filter((s) => s.expense_id === existingExpense.id)
    : [];
  const existingSplitMap = new Map(existingSplits.map((s) => [s.member_id, s]));

  let currentMode = existingExpense?.split_mode || "equal";
  const myMember = app.getMyMember();
  const defaultPayerId =
    existingExpense?.payer_member_id || myMember?.id || members[0]?.id || "";
  const defaultOrigCur = existingExpense?.orig_currency || prefCur;
  const suggestedRateFor = (fromCur) =>
    fromCur === "EUR" && baseCur === "CHF"
      ? app.displayFxRate
      : fromCur === "CHF" && baseCur === "EUR"
      ? Number((1 / app.displayFxRate).toFixed(6))
      : getSuggestedFxRate(fromCur, baseCur);
  const defaultFxRate = existingExpense?.fx_rate ?? suggestedRateFor(defaultOrigCur);
  const defaultAmountStr = isEdit
    ? (existingExpense.amount_orig_cents / 100).toFixed(2)
    : "";
  const defaultGroupCents = isEdit
    ? Math.trunc(Number(existingExpense.amount_group_cents) || 0)
    : 0;
  let manualGroupCents =
    isEdit &&
    defaultOrigCur !== baseCur &&
    defaultGroupCents > 0 &&
    defaultGroupCents !==
      convertToGroupCents(existingExpense.amount_orig_cents, defaultFxRate, defaultOrigCur, baseCur)
      ? defaultGroupCents
      : null;
  const hasCustomFx =
    isEdit &&
    defaultOrigCur !== baseCur &&
    (manualGroupCents !== null ||
      Math.abs(Number(defaultFxRate) - Number(suggestedRateFor(defaultOrigCur))) > 0.0005);
  const defaultDate = existingExpense?.expense_date || getLocalISODate();
  let selectedColor = existingExpense?.color || "";

  const participantState = members.map((m) => {
    const sp = existingSplitMap.get(m.id);
    if (isEdit) {
      return {
        memberId: m.id,
        name: m.display_name,
        color: m.color,
        included: Boolean(sp),
        value:
          currentMode === "exact"
            ? sp
              ? (sp.share_cents / 100).toFixed(2)
              : "0.00"
            : currentMode === "percentage"
            ? sp
              ? String(Number(sp.split_value))
              : "0"
            : currentMode === "weights"
            ? sp
              ? String(Number(sp.split_value))
              : "1"
            : "1",
      };
    }
    return {
      memberId: m.id,
      name: m.display_name,
      color: m.color,
      included: true,
      value:
        currentMode === "percentage"
          ? (100 / Math.max(1, members.length)).toFixed(2)
          : "1",
    };
  });

  let singleTargetId =
    currentMode === "single"
      ? existingSplits[0]?.member_id ||
        members.find((m) => m.id !== defaultPayerId)?.id ||
        members[0]?.id
      : members.find((m) => m.id !== defaultPayerId)?.id || members[0]?.id;

  let clearReceiptFlag = false;
  let pendingReceiptFile = null;

  let selectedPayerId = defaultPayerId;
  let selectedCategoryId = existingExpense?.category_id || defaultCategoryId || "";
  const hasAdvancedData = Boolean(
    existingExpense?.color ||
      existingExpense?.notes ||
      existingExpense?.receipt_path ||
      (isEdit && defaultDate !== getLocalISODate())
  );

  const curOptions = CURRENCIES.map(
    (c) =>
      `<option value="${c.code}" ${c.code === defaultOrigCur ? "selected" : ""}>${c.code}</option>`
  ).join("");

  const payerPills = members
    .map(
      (m) =>
        `<button type="button" class="tap-pill ${
          m.id === selectedPayerId ? "active" : ""
        }" data-payer-pick="${escapeHtml(m.id)}" ${!canWrite ? "disabled" : ""}>
          <span class="avatar-dot" style="background:${escapeHtml(m.color)}"></span>
          <span>${escapeHtml(m.display_name)}</span>
        </button>`
    )
    .join("");

  const catPills = [
    ...categories.map(
      (c) =>
        `<button type="button" class="tap-pill ${
          c.id === selectedCategoryId ? "active" : ""
        }" data-cat-pick="${escapeHtml(c.id)}" ${!canWrite ? "disabled" : ""}>
          <span class="swatch" style="background:${escapeHtml(c.color)}"></span>
          <span>${escapeHtml(c.short_label || c.label)}</span>
        </button>`
    ),
    `<button type="button" class="tap-pill ${
      !selectedCategoryId ? "active" : ""
    }" data-cat-pick="" ${!canWrite ? "disabled" : ""}>Aucune</button>`,
  ].join("");

  const modePills = Object.entries(SPLIT_MODE_LABELS)
    .map(
      ([key, label]) =>
        `<button type="button" class="split-pill ${
          key === currentMode ? "active" : ""
        }" data-split-mode="${key}">${escapeHtml(label)}</button>`
    )
    .join("");

  const html = `
    <form id="expenseModalForm" class="form-stack">
      <div class="amount-hero-wrap">
        <input
          type="text"
          inputmode="decimal"
          class="amount-hero-input num"
          id="mExpAmount"
          value="${escapeHtml(defaultAmountStr)}"
          placeholder="0.00"
          required
          ${!canWrite ? "disabled" : ""}
        />
        <select id="mExpCurrency" style="width:94px;font-weight:800" ${
          !canWrite ? "disabled" : ""
        }>${curOptions}</select>
      </div>

      <div class="fx-block ${defaultOrigCur === baseCur ? "hidden" : ""}" id="mFxWrap">
        <div class="fx-compact-bar">
          <div class="fx-compact-info num" id="mFxCompactText">
            = 0.00 ${escapeHtml(baseCur)}
          </div>
          ${
            canWrite
              ? `<button type="button" class="btn btn-sm fx-adjust-btn" id="mFxToggleBtn">${
                  hasCustomFx ? "Masquer" : "Ajuster"
                }</button>`
              : ""
          }
        </div>
        <div class="fx-override-panel ${hasCustomFx ? "" : "hidden"}" id="mFxOverridePanel">
          <div class="fx-override-grid">
            <div class="field">
              <label for="mExpGroupAmount">Montant réel (${escapeHtml(baseCur)})</label>
              <input
                type="text"
                inputmode="decimal"
                class="num"
                id="mExpGroupAmount"
                value="${escapeHtml(
                  defaultGroupCents > 0 ? (defaultGroupCents / 100).toFixed(2) : ""
                )}"
                placeholder="Ex. 218.35"
                ${!canWrite ? "disabled" : ""}
              />
            </div>
            <div class="field">
              <label for="mExpFxRate">Taux (1 <span id="mFxFromLabel">${escapeHtml(
                defaultOrigCur
              )}</span> → ${escapeHtml(baseCur)})</label>
              <input
                type="text"
                inputmode="decimal"
                class="num"
                id="mExpFxRate"
                value="${escapeHtml(String(defaultFxRate))}"
                ${!canWrite ? "disabled" : ""}
              />
            </div>
          </div>
          <div class="fx-override-foot">
            <span class="card-sub">Figé sur cette dépense · réf. ${escapeHtml(
              formatDateFR(app.displayFxUpdatedAt)
            )}</span>
            ${
              canWrite
                ? `<button type="button" class="fx-reset-link hidden" id="mFxResetBtn">Taux par défaut</button>`
                : ""
            }
          </div>
        </div>
      </div>

      <div class="field">
        <label for="mExpTitle">Titre</label>
        <input type="text" id="mExpTitle" value="${escapeHtml(
          existingExpense?.title || ""
        )}" placeholder="Courses, resto, Navigo…" required ${!canWrite ? "disabled" : ""} />
      </div>

      <div class="field">
        <label>Payé par</label>
        <div class="tap-pills" id="mPayerPills">${payerPills}</div>
      </div>

      <div class="field">
        <label>Catégorie</label>
        <div class="tap-pills" id="mCategoryPills">${catPills}</div>
      </div>

      <div class="field">
        <label>Répartition</label>
        <div class="split-mode-pills" id="mSplitModePills">${modePills}</div>
        <div id="mSplitEditorContainer"></div>
        <div class="split-summary-box" id="mSplitSummary"></div>
      </div>

      <details class="ux-accordion" ${hasAdvancedData ? "open" : ""}>
        <summary>+ Options (date, couleur, note, photo)</summary>
        <div class="ux-accordion-body">
          <div class="field">
            <label for="mExpDate">Date</label>
            <input type="date" id="mExpDate" value="${escapeHtml(defaultDate)}" required ${
    !canWrite ? "disabled" : ""
  } />
          </div>

          ${
            canWrite
              ? `<div class="field">
                  <label>Couleur</label>
                  ${renderColorPickerHtml(selectedColor, {
                    allowAuto: true,
                    idPrefix: "expColor",
                    palette: CATEGORY_COLORS,
                  })}
                </div>`
              : ""
          }

          <div class="field">
            <label for="mExpNotes">Note</label>
            <input type="text" id="mExpNotes" value="${escapeHtml(
              existingExpense?.notes || ""
            )}" placeholder="Optionnel" ${!canWrite ? "disabled" : ""} />
          </div>

          <div class="field">
            <label>Justificatif</label>
            <div id="mReceiptArea" class="btn-row" style="align-items:center">
              ${
                existingExpense?.receipt_path
                  ? `<button type="button" class="btn btn-sm" id="mViewReceiptBtn">Ouvrir</button>
                     ${
                       canWrite
                         ? `<button type="button" class="btn btn-danger btn-sm" id="mRemoveReceiptBtn">Retirer</button>`
                         : ""
                     }`
                  : `<span class="card-sub">Aucun</span>`
              }
            </div>
            ${
              canWrite && !app.isDemoMode
                ? `<input type="file" id="mExpReceiptFile" accept="image/*,application/pdf" style="margin-top:4px" />`
                : ""
            }
          </div>
        </div>
      </details>

      ${
        canWrite
          ? `<div class="sheet-sticky-footer">
              <button type="submit" class="btn btn-primary" style="flex:1;min-height:50px" id="mSaveExpBtn">
                ${isEdit ? "Enregistrer" : "Ajouter"}
              </button>
              ${
                isEdit
                  ? `<button type="button" class="btn btn-danger" style="min-height:50px" id="mDeleteExpBtn">Supprimer</button>`
                  : ""
              }
            </div>`
          : ""
      }
    </form>
  `;

  openModal(isEdit ? "Dépense" : "Nouvelle dépense", html, { fullMobile: true });

  const getPickedColor = bindColorPicker("expColor", selectedColor, (c) => {
    selectedColor = c;
  });

  const form = document.getElementById("expenseModalForm");
  const amountInput = document.getElementById("mExpAmount");
  const curSelect = document.getElementById("mExpCurrency");
  const fxWrap = document.getElementById("mFxWrap");
  const fxCompactText = document.getElementById("mFxCompactText");
  const fxToggleBtn = document.getElementById("mFxToggleBtn");
  const fxOverridePanel = document.getElementById("mFxOverridePanel");
  const groupAmountInput = document.getElementById("mExpGroupAmount");
  const fxInput = document.getElementById("mExpFxRate");
  const fxFromLabel = document.getElementById("mFxFromLabel");
  const fxResetBtn = document.getElementById("mFxResetBtn");
  const splitContainer = document.getElementById("mSplitEditorContainer");
  const splitSummary = document.getElementById("mSplitSummary");

  document.querySelectorAll("#mPayerPills [data-payer-pick]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!canWrite) return;
      haptic(8);
      selectedPayerId = btn.dataset.payerPick;
      document
        .querySelectorAll("#mPayerPills [data-payer-pick]")
        .forEach((b) => b.classList.toggle("active", b === btn));
      refreshSplitPreview();
    });
  });

  document.querySelectorAll("#mCategoryPills [data-cat-pick]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!canWrite) return;
      haptic(8);
      selectedCategoryId = btn.dataset.catPick;
      document
        .querySelectorAll("#mCategoryPills [data-cat-pick]")
        .forEach((b) => b.classList.toggle("active", b === btn));
    });
  });

  function getGroupTotalCents() {
    const origCents = parseAmountToCents(amountInput.value);
    const origCur = curSelect.value;
    if (origCur === baseCur) return origCents;
    if (manualGroupCents !== null && manualGroupCents > 0) {
      return manualGroupCents;
    }
    const fx = Number(String(fxInput.value).replace(",", ".")) || 1;
    return convertToGroupCents(origCents, fx, origCur, baseCur);
  }

  function buildSplitResult() {
    return computeSplits({
      totalCents: getGroupTotalCents(),
      mode: currentMode,
      participants: participantState,
      payerMemberId: selectedPayerId,
      singleTargetMemberId: singleTargetId,
    });
  }

  function updateConversionUI({ syncGroupField = true } = {}) {
    const origCur = curSelect.value;
    if (origCur === baseCur) {
      fxWrap.classList.add("hidden");
      return;
    }
    fxWrap.classList.remove("hidden");
    fxFromLabel.textContent = origCur;
    const grpCents = getGroupTotalCents();
    const rateNum = Number(String(fxInput.value).replace(",", ".")) || 1;
    const refRate = suggestedRateFor(origCur);
    const isCustom =
      manualGroupCents !== null || Math.abs(rateNum - Number(refRate)) > 0.0005;

    if (syncGroupField && groupAmountInput) {
      groupAmountInput.value = grpCents > 0 ? (grpCents / 100).toFixed(2) : "";
    }
    if (fxCompactText) {
      fxCompactText.innerHTML = `<strong>${escapeHtml(
        formatCents(grpCents, baseCur)
      )}</strong> <span class="card-sub">· 1 ${escapeHtml(origCur)} = ${rateNum.toFixed(
        4
      )} ${escapeHtml(baseCur)}${isCustom ? " (ajusté)" : " (figé)"}</span>`;
    }
    fxResetBtn?.classList.toggle("hidden", !isCustom);
  }

  function rebalancePercentages() {
    const active = participantState.filter((p) => p.included);
    if (!active.length) return;
    const baseBp = Math.floor(10000 / active.length);
    const remBp = 10000 - baseBp * active.length;
    active.forEach((p, idx) => {
      p.value = ((baseBp + (idx < remBp ? 1 : 0)) / 100).toFixed(2);
    });
    participantState.filter((p) => !p.included).forEach((p) => (p.value = "0"));
  }

  function rebalanceExact() {
    const total = getGroupTotalCents();
    const active = participantState.filter((p) => p.included);
    if (!active.length || total <= 0) return;
    const eq = computeSplits({
      totalCents: total,
      mode: "equal",
      participants: active,
      payerMemberId: selectedPayerId,
    });
    const map = new Map(eq.splits.map((s) => [s.member_id, s.share_cents]));
    participantState.forEach((p) => {
      p.value = ((map.get(p.memberId) || 0) / 100).toFixed(2);
    });
  }

  function refreshSplitPreview(opts = {}) {
    updateConversionUI(opts);
    const res = buildSplitResult();
    const shareByMember = new Map(res.splits.map((s) => [s.member_id, s.share_cents]));

    participantState.forEach((p, idx) => {
      const el = document.getElementById(`mSharePrev-${idx}`);
      if (el) {
        const cents = shareByMember.get(p.memberId) || 0;
        el.textContent = p.included ? formatCents(cents, baseCur) : "—";
      }
    });

    if (res.valid) {
      splitSummary.className = "split-summary-box valid";
      splitSummary.textContent = `✓ ${formatCents(getGroupTotalCents(), baseCur)}${
        res.residualCents > 0 ? ` (+${res.residualCents} ct ajusté)` : ""
      }`;
    } else {
      splitSummary.className = "split-summary-box invalid";
      splitSummary.textContent = res.error || "Montant requis";
    }
  }

  function renderSplitEditor() {
    if (currentMode === "single") {
      const opts = members
        .map(
          (m) =>
            `<option value="${escapeHtml(m.id)}" ${
              m.id === singleTargetId ? "selected" : ""
            }>${escapeHtml(m.display_name)}</option>`
        )
        .join("");
      splitContainer.innerHTML = `
        <div class="field" style="margin-top:8px">
          <label for="mSingleTarget">Imputé à</label>
          <select id="mSingleTarget" ${!canWrite ? "disabled" : ""}>${opts}</select>
        </div>
      `;
      document.getElementById("mSingleTarget")?.addEventListener("change", (e) => {
        singleTargetId = e.target.value;
        refreshSplitPreview();
      });
      refreshSplitPreview();
      return;
    }

    const showInput = currentMode !== "equal";
    const unitHint =
      currentMode === "percentage" ? "%" : currentMode === "weights" ? "×" : baseCur;

    splitContainer.innerHTML = `
      <div class="split-rows">
        ${participantState
          .map(
            (p, idx) => `
          <div class="split-participant ${!p.included ? "excluded" : ""}">
            <input type="checkbox" class="split-inc-cb" data-pidx="${idx}" ${
              p.included ? "checked" : ""
            } ${!canWrite ? "disabled" : ""} />
            <div class="member-ident">
              <span class="avatar-dot" style="background:${escapeHtml(p.color)}"></span>
              <span class="member-name">${escapeHtml(p.name)}</span>
            </div>
            ${
              showInput
                ? `<div style="display:flex;align-items:center;gap:4px">
                    <input type="text" inputmode="decimal" class="split-val-input" data-pidx="${idx}" value="${escapeHtml(
                      p.value
                    )}" ${!p.included || !canWrite ? "disabled" : ""} />
                    <span class="card-sub">${escapeHtml(unitHint)}</span>
                  </div>`
                : `<span></span>`
            }
            <div class="split-share-preview num" id="mSharePrev-${idx}">—</div>
          </div>`
          )
          .join("")}
      </div>
    `;

    splitContainer.querySelectorAll(".split-inc-cb").forEach((cb) => {
      cb.addEventListener("change", (e) => {
        haptic(8);
        const idx = Number(e.target.dataset.pidx);
        participantState[idx].included = e.target.checked;
        if (currentMode === "percentage") rebalancePercentages();
        renderSplitEditor();
      });
    });

    splitContainer.querySelectorAll(".split-val-input").forEach((inp) => {
      inp.addEventListener("input", (e) => {
        const idx = Number(e.target.dataset.pidx);
        participantState[idx].value = e.target.value;
        refreshSplitPreview();
      });
    });

    refreshSplitPreview();
  }

  document.querySelectorAll("#mSplitModePills .split-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!canWrite) return;
      haptic(8);
      currentMode = btn.dataset.splitMode;
      document
        .querySelectorAll("#mSplitModePills .split-pill")
        .forEach((b) => b.classList.toggle("active", b === btn));
      if (currentMode === "percentage") rebalancePercentages();
      if (currentMode === "exact") rebalanceExact();
      if (currentMode === "weights") {
        participantState.forEach((p) => {
          if (!p.value || Number(p.value) <= 0) p.value = "1";
        });
      }
      renderSplitEditor();
    });
  });

  fxToggleBtn?.addEventListener("click", () => {
    haptic(6);
    const isHidden = fxOverridePanel.classList.toggle("hidden");
    fxToggleBtn.textContent = isHidden ? "Ajuster" : "Masquer";
    if (!isHidden) groupAmountInput?.focus();
  });

  fxResetBtn?.addEventListener("click", () => {
    haptic(6);
    manualGroupCents = null;
    fxInput.value = String(suggestedRateFor(curSelect.value));
    refreshSplitPreview({ syncGroupField: true });
  });

  curSelect.addEventListener("change", () => {
    const c = curSelect.value;
    manualGroupCents = null;
    fxInput.value = String(suggestedRateFor(c));
    refreshSplitPreview({ syncGroupField: true });
  });

  amountInput.addEventListener("input", () => {
    // Si l'utilisateur a saisi un montant réel débité fixe, on recalcule le taux implicite exact
    if (manualGroupCents !== null && manualGroupCents > 0 && curSelect.value !== baseCur) {
      const origCents = parseAmountToCents(amountInput.value);
      if (origCents > 0) {
        fxInput.value = String(computeImpliedFxRate(origCents, manualGroupCents));
      }
      refreshSplitPreview({ syncGroupField: false });
      return;
    }
    refreshSplitPreview({ syncGroupField: true });
  });

  groupAmountInput?.addEventListener("input", () => {
    const grpCents = parseAmountToCents(groupAmountInput.value);
    const origCents = parseAmountToCents(amountInput.value);
    if (grpCents > 0) {
      manualGroupCents = grpCents;
      if (origCents > 0) {
        fxInput.value = String(computeImpliedFxRate(origCents, grpCents));
      }
    } else {
      manualGroupCents = null;
    }
    refreshSplitPreview({ syncGroupField: false });
  });

  fxInput.addEventListener("input", () => {
    manualGroupCents = null;
    refreshSplitPreview({ syncGroupField: true });
  });

  document.getElementById("mExpReceiptFile")?.addEventListener("change", (e) => {
    pendingReceiptFile = e.target.files?.[0] || null;
    if (pendingReceiptFile) clearReceiptFlag = false;
  });

  document.getElementById("mViewReceiptBtn")?.addEventListener("click", async () => {
    try {
      const url = await app.getReceiptUrl(existingExpense.receipt_path);
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (err) {
      app.toast(formatErrorMessage(err), true);
    }
  });

  document.getElementById("mRemoveReceiptBtn")?.addEventListener("click", () => {
    clearReceiptFlag = true;
    pendingReceiptFile = null;
    document.getElementById("mReceiptArea").innerHTML = `<span class="card-sub">Sera retiré</span>`;
  });

  document.getElementById("mDeleteExpBtn")?.addEventListener("click", async () => {
    if (!confirm(`Supprimer « ${existingExpense.title} » ?`)) return;
    const btn = document.getElementById("mDeleteExpBtn");
    btn.disabled = true;
    try {
      await app.handleDeleteExpense(existingExpense);
      haptic(18);
      closeModal();
    } catch (err) {
      btn.disabled = false;
      app.toast(formatErrorMessage(err), true);
    }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!canWrite) return;

    const title = document.getElementById("mExpTitle").value.trim();
    const origCents = parseAmountToCents(amountInput.value);
    const origCurrency = curSelect.value;
    const groupCents = getGroupTotalCents();
    const fxRate =
      origCurrency === baseCur
        ? 1
        : manualGroupCents !== null && origCents > 0 && groupCents > 0
        ? computeImpliedFxRate(origCents, groupCents)
        : Number(String(fxInput.value).replace(",", "."));
    if (!title || origCents <= 0 || groupCents <= 0 || !Number.isFinite(fxRate) || fxRate <= 0) {
      app.toast("Vérifie le montant et le titre.", true);
      return;
    }

    const splitRes = buildSplitResult();
    if (!splitRes.valid) {
      app.toast(splitRes.error, true);
      return;
    }

    const saveBtn = document.getElementById("mSaveExpBtn");
    saveBtn.disabled = true;
    saveBtn.textContent = "Enregistrement…";

    try {
      let receiptPath = null;
      if (pendingReceiptFile && !app.isDemoMode) {
        const prepared = await compressReceiptFile(pendingReceiptFile);
        receiptPath = await app.uploadReceipt(prepared);
      }

      await app.handleSaveExpense({
        groupId: group.id,
        expenseId: existingExpense?.id || null,
        expectedVersion: existingExpense?.version ?? null,
        title,
        categoryId: selectedCategoryId || null,
        payerMemberId: selectedPayerId,
        expenseDate: document.getElementById("mExpDate").value,
        amountOrigCents: origCents,
        origCurrency,
        fxRate,
        amountGroupCents: groupCents,
        splitMode: currentMode,
        color: getPickedColor() || null,
        notes: document.getElementById("mExpNotes").value.trim(),
        receiptPath,
        previousReceiptPath: existingExpense?.receipt_path || null,
        clearReceipt: clearReceiptFlag,
        splits: splitRes.splits,
      });

      haptic(15);
      closeModal();
    } catch (err) {
      saveBtn.disabled = false;
      saveBtn.textContent = isEdit ? "Enregistrer" : "Ajouter";
      app.toast(formatErrorMessage(err), true);
      if (String(err?.message || "").includes("CONFLICT_VERSION")) {
        await app.refreshActiveGroup();
        closeModal();
      }
    }
  });

  renderSplitEditor();
  if (!isEdit && canWrite) {
    setTimeout(() => amountInput.focus(), 120);
  }
}

// ============================================================================
// TIROIR : PROFIL MEMBRE (Pseudo, Couleur, Bourse CHF/EUR, Rôle)
// ============================================================================

export function openMemberProfileModal(app, member) {
  const { group } = app.data;
  const baseCur = group.base_currency || "CHF";
  const isAdmin = app.isAdmin();
  const isMe = !app.isDemoMode && member.user_id === app.session?.user?.id;
  const canEditIdentity = isAdmin || isMe || app.isDemoMode || (!member.user_id && app.canWrite());

  // Les bourses sont calculées en CHF par défaut (tout en laissant le choix CHF/EUR)
  let grantCur = "CHF";
  const displayedGrant = convertDisplayCents(
    member.initial_grant_cents || 0,
    baseCur,
    grantCur,
    app.displayFxRate
  );

  const html = `
    <form id="memberProfileForm" class="form-stack">
      <div class="field">
        <label for="mpName">Pseudo</label>
        <input type="text" id="mpName" value="${escapeHtml(member.display_name)}" required ${
    !canEditIdentity ? "disabled" : ""
  } />
      </div>

      <div class="field">
        <label>Couleur</label>
        ${renderColorPickerHtml(member.color || "#2cc7c1", {
          allowAuto: false,
          idPrefix: "mpColor",
          palette: PROFILE_COLORS,
        })}
      </div>

      <div class="field">
        <label for="mpGrant">Bourse / cagnotte</label>
        <div class="amount-row">
          <input type="text" inputmode="decimal" id="mpGrant" value="${escapeHtml(
            (displayedGrant / 100).toFixed(2)
          )}" ${!canEditIdentity ? "disabled" : ""} />
          <div class="segmented segmented-2" id="mpGrantCurSwitch">
            <button type="button" class="seg-btn ${grantCur === "CHF" ? "active" : ""}" data-gcur="CHF">CHF</button>
            <button type="button" class="seg-btn ${grantCur === "EUR" ? "active" : ""}" data-gcur="EUR">EUR</button>
          </div>
        </div>
        <span class="card-sub num" id="mpGrantHint"></span>
      </div>

      ${
        isAdmin
          ? `<div class="field">
              <label for="mpRole">Rôle</label>
              <select id="mpRole">
                <option value="admin" ${member.role === "admin" ? "selected" : ""}>Admin</option>
                <option value="member" ${member.role === "member" ? "selected" : ""}>Membre</option>
                <option value="viewer" ${member.role === "viewer" ? "selected" : ""}>Lecture seule</option>
              </select>
            </div>`
          : ""
      }

      ${
        canEditIdentity
          ? `<div class="btn-row" style="margin-top:6px">
              <button type="submit" class="btn btn-primary" style="flex:1" id="mpSaveBtn">Enregistrer</button>
              ${
                isAdmin && !isMe
                  ? `<button type="button" class="btn btn-danger" id="mpDeleteBtn">Retirer</button>`
                  : ""
              }
            </div>`
          : ""
      }
    </form>
  `;

  openModal(member.display_name, html);

  const getColor = bindColorPicker("mpColor", member.color || "#2cc7c1");
  const grantInput = document.getElementById("mpGrant");
  const grantHint = document.getElementById("mpGrantHint");

  const getGrantInBaseCents = () => {
    const rawCents = Math.max(0, parseAmountToCents(grantInput.value));
    return convertDisplayCents(rawCents, grantCur, baseCur, app.displayFxRate);
  };

  const updateHint = () => {
    if (grantCur === baseCur) {
      grantHint.textContent = "";
    } else {
      grantHint.textContent = `≈ ${formatCents(getGrantInBaseCents(), baseCur)} enregistré`;
    }
  };

  document.querySelectorAll("#mpGrantCurSwitch [data-gcur]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextCur = btn.dataset.gcur;
      if (nextCur === grantCur) return;
      haptic(8);
      // Convertir la valeur saisie vers la nouvelle devise pour confort immédiat
      const curCents = Math.max(0, parseAmountToCents(grantInput.value));
      const converted = convertDisplayCents(curCents, grantCur, nextCur, app.displayFxRate);
      grantCur = nextCur;
      grantInput.value = (converted / 100).toFixed(2);
      document
        .querySelectorAll("#mpGrantCurSwitch [data-gcur]")
        .forEach((b) => b.classList.toggle("active", b === btn));
      updateHint();
    });
  });

  grantInput.addEventListener("input", updateHint);
  updateHint();

  document.getElementById("mpDeleteBtn")?.addEventListener("click", async () => {
    if (!confirm(`Retirer ${member.display_name} du groupe ?`)) return;
    try {
      await app.handleRemoveMember(member);
      closeModal();
    } catch (err) {
      app.toast(formatErrorMessage(err), true);
    }
  });

  document.getElementById("memberProfileForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!canEditIdentity) return;
    const btn = document.getElementById("mpSaveBtn");
    btn.disabled = true;
    try {
      await app.handleUpdateMemberProfile(member, {
        displayName: document.getElementById("mpName").value.trim(),
        color: getColor() || member.color,
        initialGrantCents: getGrantInBaseCents(),
        role: isAdmin ? document.getElementById("mpRole").value : member.role,
      });
      haptic(12);
      closeModal();
    } catch (err) {
      btn.disabled = false;
      app.toast(formatErrorMessage(err), true);
    }
  });
}

// ============================================================================
// TIROIR : AJOUTER UN MEMBRE (Pseudo, Couleur, Bourse CHF/EUR, Rôle)
// ============================================================================

export function openAddMemberModal(app) {
  const { group, members } = app.data;
  const baseCur = group.base_currency || "CHF";
  const nextColor = PROFILE_COLORS[members.length % PROFILE_COLORS.length];
  let grantCur = "CHF";

  const html = `
    <form id="addMemberForm" class="form-stack">
      <div class="field">
        <label for="amName">Pseudo</label>
        <input type="text" id="amName" placeholder="Ex: Jade, Léo…" required />
      </div>

      <div class="field">
        <label>Couleur</label>
        ${renderColorPickerHtml(nextColor, {
          allowAuto: false,
          idPrefix: "amColor",
          palette: PROFILE_COLORS,
        })}
      </div>

      <div class="field">
        <label for="amGrant">Bourse / cagnotte (optionnel)</label>
        <div class="amount-row">
          <input type="text" inputmode="decimal" id="amGrant" value="0.00" />
          <div class="segmented segmented-2" id="amGrantCurSwitch">
            <button type="button" class="seg-btn ${grantCur === "CHF" ? "active" : ""}" data-gcur="CHF">CHF</button>
            <button type="button" class="seg-btn ${grantCur === "EUR" ? "active" : ""}" data-gcur="EUR">EUR</button>
          </div>
        </div>
      </div>

      <div class="field">
        <label for="amRole">Rôle</label>
        <select id="amRole">
          <option value="member">Membre</option>
          <option value="viewer">Lecture seule</option>
          <option value="admin">Admin</option>
        </select>
      </div>

      <button type="submit" class="btn btn-primary btn-block" id="amSubmitBtn">Ajouter</button>
    </form>
  `;

  openModal("Nouveau membre", html);
  const getColor = bindColorPicker("amColor", nextColor);

  document.querySelectorAll("#amGrantCurSwitch [data-gcur]").forEach((btn) => {
    btn.addEventListener("click", () => {
      haptic(8);
      grantCur = btn.dataset.gcur;
      document
        .querySelectorAll("#amGrantCurSwitch [data-gcur]")
        .forEach((b) => b.classList.toggle("active", b === btn));
    });
  });

  document.getElementById("addMemberForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("amSubmitBtn");
    btn.disabled = true;
    try {
      const rawCents = Math.max(0, parseAmountToCents(document.getElementById("amGrant").value));
      const baseCents = convertDisplayCents(rawCents, grantCur, baseCur, app.displayFxRate);
      await app.handleAddMember({
        displayName: document.getElementById("amName").value.trim(),
        role: document.getElementById("amRole").value,
        color: getColor() || nextColor,
        initialGrantCents: baseCents,
      });
      haptic(12);
      closeModal();
    } catch (err) {
      btn.disabled = false;
      app.toast(formatErrorMessage(err), true);
    }
  });
}

// ============================================================================
// TIROIR : BUDGET GÉNÉRAL (Plafond total en CHF ou EUR)
// ============================================================================

export function openGlobalBudgetModal(app) {
  const { group, categories } = app.data;
  const baseCur = group.base_currency || "CHF";
  let cur = app.displayCurrency || baseCur;
  const currentBase = Math.trunc(Number(group.global_budget_cents) || 0);
  const catSumBase = categories.reduce((s, c) => s + Math.trunc(Number(c.budget_cents) || 0), 0);

  const displayedCurrent = convertDisplayCents(currentBase, baseCur, cur, app.displayFxRate);

  const html = `
    <form id="globalBudgetForm" class="form-stack">
      <div class="field">
        <label for="gbAmount">Plafond global à ne pas dépasser</label>
        <div class="amount-row">
          <input type="text" inputmode="decimal" id="gbAmount" value="${escapeHtml(
            (displayedCurrent / 100).toFixed(2)
          )}" placeholder="0.00" />
          <div class="segmented segmented-2" id="gbCurSwitch">
            <button type="button" class="seg-btn ${cur === "CHF" ? "active" : ""}" data-gbcur="CHF">CHF</button>
            <button type="button" class="seg-btn ${cur === "EUR" ? "active" : ""}" data-gbcur="EUR">EUR</button>
          </div>
        </div>
        <span class="card-sub">0 = pas de limite globale</span>
      </div>

      ${
        catSumBase > 0
          ? `<button type="button" class="btn btn-sm" id="gbUseCatSumBtn">
              Utiliser la somme des catégories (${escapeHtml(
                app.fmtAmount(catSumBase, { compact: true })
              )})
            </button>`
          : ""
      }

      <button type="submit" class="btn btn-primary btn-block" id="gbSaveBtn">Enregistrer</button>
    </form>
  `;

  openModal("Budget général", html);

  const input = document.getElementById("gbAmount");
  document.querySelectorAll("#gbCurSwitch [data-gbcur]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextCur = btn.dataset.gbcur;
      if (nextCur === cur) return;
      haptic(8);
      const valCents = Math.max(0, parseAmountToCents(input.value));
      input.value = (convertDisplayCents(valCents, cur, nextCur, app.displayFxRate) / 100).toFixed(2);
      cur = nextCur;
      document
        .querySelectorAll("#gbCurSwitch [data-gbcur]")
        .forEach((b) => b.classList.toggle("active", b === btn));
    });
  });

  document.getElementById("gbUseCatSumBtn")?.addEventListener("click", () => {
    haptic(8);
    const val = convertDisplayCents(catSumBase, baseCur, cur, app.displayFxRate);
    input.value = (val / 100).toFixed(2);
  });

  document.getElementById("globalBudgetForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("gbSaveBtn");
    btn.disabled = true;
    try {
      const rawCents = Math.max(0, parseAmountToCents(input.value));
      const baseCents = convertDisplayCents(rawCents, cur, baseCur, app.displayFxRate);
      await app.handleUpdateGlobalBudget(baseCents);
      haptic(14);
      closeModal();
    } catch (err) {
      btn.disabled = false;
      app.toast(formatErrorMessage(err), true);
    }
  });
}

// ============================================================================
// TIROIR : GROUPES (CHANGER / ÉDITER / SUPPRIMER / CRÉER / REJOINDRE)
// ============================================================================

export function openGroupSwitcherModal(app, initialTab = "list") {
  const groups = app.groups || [];
  const activeId = app.activeGroupId;

  const groupRows = groups.length
    ? groups
        .map(
          (g) => `
        <div class="group-row ${g.id === activeId ? "active" : ""}">
          <button type="button" class="group-row-main" data-select-group="${escapeHtml(g.id)}">
            <div class="exp-title">
              <span class="exp-title-text">${escapeHtml(g.name)}</span>
              ${g.id === activeId ? `<span class="badge badge-accent">Actif</span>` : ""}
            </div>
            <div class="exp-meta">
              <span>${escapeHtml(g.base_currency)}</span>
              <span>• ${escapeHtml(g.invite_code)}</span>
            </div>
          </button>
          <button type="button" class="btn btn-sm" data-edit-group="${escapeHtml(
            g.id
          )}" aria-label="Éditer ${escapeHtml(g.name)}">Éditer</button>
        </div>`
        )
        .join("")
    : `<div class="empty-state">Aucun groupe</div>`;

  const curOpts = CURRENCIES.map(
    (c) => `<option value="${c.code}">${c.code}</option>`
  ).join("");

  const html = `
    <div class="segmented segmented-full" style="margin-bottom:14px">
      <button type="button" class="seg-btn ${initialTab === "list" ? "active" : ""}" data-gs-tab="list">Groupes</button>
      <button type="button" class="seg-btn ${initialTab === "create" ? "active" : ""}" data-gs-tab="create">Créer</button>
      <button type="button" class="seg-btn ${initialTab === "join" ? "active" : ""}" data-gs-tab="join">Rejoindre</button>
    </div>

    <div id="gsTabList" class="${initialTab === "list" ? "" : "hidden"}">
      <div class="exp-list">${groupRows}</div>
    </div>

    <form id="gsCreateForm" class="form-stack ${initialTab === "create" ? "" : "hidden"}">
      <div class="field">
        <label for="gsName">Nom</label>
        <input type="text" id="gsName" placeholder="Ex. Paris, Voyage, Coloc" required />
      </div>
      <div class="field">
        <label for="gsCurrency">Devise de base</label>
        <select id="gsCurrency">${curOpts}</select>
      </div>
      <div class="field">
        <label for="gsCreatorName">Ton pseudo</label>
        <input type="text" id="gsCreatorName" value="${escapeHtml(
          app.getDefaultDisplayName()
        )}" required />
      </div>
      <button type="submit" class="btn btn-primary btn-block" id="gsCreateSubmitBtn">Créer</button>
    </form>

    <form id="gsJoinForm" class="form-stack ${initialTab === "join" ? "" : "hidden"}">
      <div class="field">
        <label for="gsInviteCode">Code reçu</label>
        <input type="text" id="gsInviteCode" placeholder="A1B2C3D4" style="text-transform:uppercase;letter-spacing:0.12em" required />
      </div>
      <div class="field">
        <label for="gsJoinName">Ton pseudo</label>
        <input type="text" id="gsJoinName" value="${escapeHtml(
          app.getDefaultDisplayName()
        )}" required />
      </div>
      <button type="submit" class="btn btn-primary btn-block" id="gsJoinSubmitBtn">Rejoindre</button>
    </form>
  `;

  openModal("Groupes", html);

  const tabs = {
    list: document.getElementById("gsTabList"),
    create: document.getElementById("gsCreateForm"),
    join: document.getElementById("gsJoinForm"),
  };

  document.querySelectorAll("[data-gs-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.gsTab;
      document
        .querySelectorAll("[data-gs-tab]")
        .forEach((b) => b.classList.toggle("active", b === btn));
      Object.entries(tabs).forEach(([k, el]) =>
        el.classList.toggle("hidden", k !== target)
      );
    });
  });

  document.querySelectorAll("[data-select-group]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      haptic(8);
      closeModal();
      await app.selectGroup(btn.dataset.selectGroup);
    });
  });

  document.querySelectorAll("[data-edit-group]").forEach((btn) => {
    btn.addEventListener("click", () => {
      haptic(8);
      const target = groups.find((g) => g.id === btn.dataset.editGroup);
      if (target) openEditGroupModal(app, target);
    });
  });

  document.getElementById("gsCreateForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("gsCreateSubmitBtn");
    btn.disabled = true;
    try {
      await app.handleCreateGroup({
        name: document.getElementById("gsName").value.trim(),
        description: "",
        baseCurrency: document.getElementById("gsCurrency").value,
        preset: "standard",
        creatorName: document.getElementById("gsCreatorName").value.trim(),
      });
      haptic(14);
      closeModal();
    } catch (err) {
      btn.disabled = false;
      app.toast(formatErrorMessage(err), true);
    }
  });

  document.getElementById("gsJoinForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (app.isDemoMode) {
      app.toast("Connecte-toi pour rejoindre un groupe.", true);
      return;
    }
    const btn = document.getElementById("gsJoinSubmitBtn");
    btn.disabled = true;
    try {
      await app.handleJoinGroup(
        document.getElementById("gsInviteCode").value.trim(),
        document.getElementById("gsJoinName").value.trim()
      );
      haptic(14);
      closeModal();
    } catch (err) {
      btn.disabled = false;
      app.toast(formatErrorMessage(err), true);
    }
  });
}

export function openEditGroupModal(app, group) {
  const curOpts = CURRENCIES.map(
    (c) =>
      `<option value="${c.code}" ${
        c.code === (group.base_currency || "CHF") ? "selected" : ""
      }>${c.code}</option>`
  ).join("");

  const html = `
    <form id="editGroupForm" class="form-stack">
      <div class="field">
        <label for="egName">Nom du groupe</label>
        <input type="text" id="egName" value="${escapeHtml(
          group.name || ""
        )}" placeholder="Ex. Paris, Voyage, Coloc" required maxlength="80" />
      </div>

      <div class="field">
        <label for="egDesc">Lieu / note (optionnel)</label>
        <input type="text" id="egDesc" value="${escapeHtml(
          group.description || ""
        )}" placeholder="Ex. Appartement, séjour…" maxlength="120" />
      </div>

      <div class="field">
        <label for="egCurrency">Devise de base</label>
        <select id="egCurrency">${curOpts}</select>
        <span class="card-sub">Les nouveaux montants seront convertis vers cette devise.</span>
      </div>

      <div class="btn-row" style="margin-top:4px">
        <button type="button" class="btn" id="egBackBtn">← Retour</button>
        <button type="submit" class="btn btn-primary" style="flex:1" id="egSaveBtn">Enregistrer</button>
      </div>

      <div style="border-top:1px solid var(--border);padding-top:14px;margin-top:6px">
        <button type="button" class="btn btn-danger btn-block" id="egDeleteBtn">
          Supprimer ce groupe
        </button>
      </div>
    </form>
  `;

  openModal("Modifier le groupe", html);

  document.getElementById("egBackBtn")?.addEventListener("click", () => {
    openGroupSwitcherModal(app, "list");
  });

  document.getElementById("editGroupForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = document.getElementById("egName").value.trim();
    if (!name) return;
    const btn = document.getElementById("egSaveBtn");
    btn.disabled = true;
    try {
      await app.handleUpdateGroup(group.id, {
        name,
        description: document.getElementById("egDesc").value.trim(),
        base_currency: document.getElementById("egCurrency").value,
      });
      haptic(12);
      closeModal();
    } catch (err) {
      btn.disabled = false;
      app.toast(formatErrorMessage(err), true);
    }
  });

  document.getElementById("egDeleteBtn").addEventListener("click", () => {
    openConfirmSheet({
      title: "Supprimer ce groupe ?",
      message: `Tu vas supprimer définitivement « ${group.name} ».`,
      note: "Action irréversible : toutes les dépenses, catégories, bourses et virements de ce groupe seront supprimés.",
      confirmLabel: "Supprimer définitivement",
      cancelLabel: "Annuler",
      danger: true,
      onConfirm: async () => {
        try {
          await app.handleDeleteGroup(group);
        } catch (err) {
          app.toast(formatErrorMessage(err), true);
        }
      },
    });
  });
}

// ============================================================================
// TIROIR : REMBOURSEMENT
// ============================================================================

export function openSettlementModal(app, preset = null) {
  const { group, members } = app.data;
  const baseCur = group.base_currency || "CHF";
  let cur = app.displayCurrency || baseCur;
  const fromId = preset?.fromMemberId || members[0]?.id || "";
  const toId =
    preset?.toMemberId || members.find((m) => m.id !== fromId)?.id || members[0]?.id || "";
  const displayedPreset = preset?.amountCents
    ? convertDisplayCents(preset.amountCents, baseCur, cur, app.displayFxRate)
    : 0;
  const amtStr = displayedPreset ? (displayedPreset / 100).toFixed(2) : "";

  const memberOpts = (selected) =>
    members
      .map(
        (m) =>
          `<option value="${escapeHtml(m.id)}" ${
            m.id === selected ? "selected" : ""
          }>${escapeHtml(m.display_name)}</option>`
      )
      .join("");

  const html = `
    <form id="settlementModalForm" class="form-stack">
      <div class="form-grid">
        <div class="field">
          <label for="stFrom">De (celui qui paie)</label>
          <select id="stFrom">${memberOpts(fromId)}</select>
        </div>
        <div class="field">
          <label for="stTo">À (celui qui reçoit)</label>
          <select id="stTo">${memberOpts(toId)}</select>
        </div>
      </div>
      <div class="field">
        <label for="stAmount">Montant</label>
        <div class="amount-row">
          <input type="text" inputmode="decimal" id="stAmount" value="${escapeHtml(
            amtStr
          )}" placeholder="0.00" required />
          <div class="segmented segmented-2" id="stCurSwitch">
            <button type="button" class="seg-btn ${cur === "CHF" ? "active" : ""}" data-stcur="CHF">CHF</button>
            <button type="button" class="seg-btn ${cur === "EUR" ? "active" : ""}" data-stcur="EUR">EUR</button>
          </div>
        </div>
      </div>
      <div class="field">
        <label for="stDate">Date</label>
        <input type="date" id="stDate" value="${escapeHtml(getLocalISODate())}" required />
      </div>
      <div class="field">
        <label for="stNote">Note</label>
        <input type="text" id="stNote" placeholder="TWINT, virement…" />
      </div>
      <button type="submit" class="btn btn-primary btn-block" id="stSubmitBtn">Valider le virement ✓</button>
    </form>
  `;

  openModal("Enregistrer un virement", html);

  const stInput = document.getElementById("stAmount");
  document.querySelectorAll("#stCurSwitch [data-stcur]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextCur = btn.dataset.stcur;
      if (nextCur === cur) return;
      haptic(8);
      const cents = Math.max(0, parseAmountToCents(stInput.value));
      if (cents > 0) {
        stInput.value = (
          convertDisplayCents(cents, cur, nextCur, app.displayFxRate) / 100
        ).toFixed(2);
      }
      cur = nextCur;
      document
        .querySelectorAll("#stCurSwitch [data-stcur]")
        .forEach((b) => b.classList.toggle("active", b === btn));
    });
  });

  document.getElementById("settlementModalForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fromMemberId = document.getElementById("stFrom").value;
    const toMemberId = document.getElementById("stTo").value;
    const rawCents = parseAmountToCents(stInput.value);
    const amountCents = convertDisplayCents(rawCents, cur, baseCur, app.displayFxRate);
    if (fromMemberId === toMemberId || amountCents <= 0) {
      app.toast("Vérifie les membres et le montant.", true);
      return;
    }
    const btn = document.getElementById("stSubmitBtn");
    btn.disabled = true;
    try {
      await app.handleCreateSettlement({
        groupId: group.id,
        fromMemberId,
        toMemberId,
        amountCents,
        settlementDate: document.getElementById("stDate").value,
        note: document.getElementById("stNote").value.trim(),
      });
      haptic(15);
      closeModal();
    } catch (err) {
      btn.disabled = false;
      app.toast(formatErrorMessage(err), true);
    }
  });
}

// ============================================================================
// TIROIR : CATÉGORIE (Couleur + Budget CHF/EUR)
// ============================================================================

export function openCategoryModal(app, category = null) {
  const { group } = app.data;
  const baseCur = (group.base_currency || "CHF").toUpperCase();
  const isEdit = Boolean(category);
  const catMeta = isEdit
    ? parseCategoryBudgetMeta(category, baseCur)
    : {
        currency: (app.displayCurrency || baseCur).toUpperCase(),
        amountCents: 0,
        cleanHint: "",
        hasFixedCurrency: false,
        excludeFromGlobalBudget: false,
      };
  let cur = catMeta.currency === "EUR" ? "EUR" : "CHF";
  const initialCents = catMeta.amountCents;
  const includeInGlobalInit = !catMeta.excludeFromGlobalBudget;

  const html = `
    <form id="categoryModalForm" class="form-stack">
      <div class="field">
        <label for="catLabel">Nom</label>
        <input type="text" id="catLabel" value="${escapeHtml(
          category?.label || ""
        )}" placeholder="Courses, Sorties…" required />
      </div>
      <div class="field">
        <label for="catShort">Nom court</label>
        <input type="text" id="catShort" value="${escapeHtml(
          category?.short_label || ""
        )}" placeholder="Courses" maxlength="24" required />
      </div>
      <div class="field">
        <label>Couleur</label>
        ${renderColorPickerHtml(category?.color || "#2cc7c1", {
          allowAuto: false,
          idPrefix: "catColor",
          palette: CATEGORY_COLORS,
        })}
      </div>
      <div class="field">
        <label for="catBudget">Plafond & devise fixe (0 = illimité)</label>
        <div class="amount-row">
          <input type="text" inputmode="decimal" id="catBudget" value="${escapeHtml(
            (initialCents / 100).toFixed(2)
          )}" />
          <div class="segmented segmented-2" id="catCurSwitch">
            <button type="button" class="seg-btn ${cur === "CHF" ? "active" : ""}" data-ccur="CHF">CHF</button>
            <button type="button" class="seg-btn ${cur === "EUR" ? "active" : ""}" data-ccur="EUR">EUR</button>
          </div>
        </div>
        <span class="card-sub">Ce budget reste fixé dans la devise choisie ci-dessus.</span>
      </div>
      <label class="toggle-row" for="catIncludeGlobal">
        <div>
          <div class="toggle-row-title">Inclure dans le budget général</div>
          <div class="card-sub">Décoche pour les dépenses perso (ex. argent de poche).</div>
        </div>
        <input type="checkbox" id="catIncludeGlobal" ${includeInGlobalInit ? "checked" : ""} />
      </label>
      <div class="field">
        <label for="catThreshold">Alerte à (%)</label>
        <input type="number" id="catThreshold" min="10" max="100" value="${
          category?.alert_threshold_pct ?? 80
        }" />
      </div>
      <div class="btn-row">
        <button type="submit" class="btn btn-primary" style="flex:1" id="catSaveBtn">
          ${isEdit ? "Enregistrer" : "Ajouter"}
        </button>
        ${
          isEdit
            ? `<button type="button" class="btn btn-danger" id="catDelBtn">Supprimer</button>`
            : ""
        }
      </div>
    </form>
  `;

  openModal(isEdit ? "Catégorie" : "Nouvelle catégorie", html);

  const getColor = bindColorPicker("catColor", category?.color || "#2cc7c1");
  const budgetInput = document.getElementById("catBudget");

  document.querySelectorAll("#catCurSwitch [data-ccur]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextCur = btn.dataset.ccur;
      if (nextCur === cur) return;
      haptic(8);
      cur = nextCur;
      document
        .querySelectorAll("#catCurSwitch [data-ccur]")
        .forEach((b) => b.classList.toggle("active", b === btn));
    });
  });

  document.getElementById("catDelBtn")?.addEventListener("click", () => {
    openConfirmSheet({
      title: "Supprimer cette catégorie ?",
      message: `Supprimer « ${category.label} » ?`,
      note: "Tes dépenses déjà enregistrées ne seront PAS supprimées : elles passeront simplement en « Sans catégorie ».",
      confirmLabel: "Supprimer",
      cancelLabel: "Annuler",
      danger: true,
      onConfirm: async () => {
        try {
          await app.handleDeleteCategory(category);
        } catch (err) {
          app.toast(formatErrorMessage(err), true);
        }
      },
    });
  });

  document.getElementById("categoryModalForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("catSaveBtn");
    btn.disabled = true;
    try {
      const rawCents = Math.max(0, parseAmountToCents(budgetInput.value));
      const baseCents = convertDisplayCents(rawCents, cur, baseCur, app.displayFxRate);
      const excludeFromGlobalBudget = !document.getElementById("catIncludeGlobal").checked;
      await app.handleSaveCategory({
        id: category?.id || null,
        label: document.getElementById("catLabel").value.trim(),
        short_label: document.getElementById("catShort").value.trim(),
        color: getColor() || "#2cc7c1",
        budget_cents: baseCents,
        alert_threshold_pct: Math.min(
          100,
          Math.max(10, Number(document.getElementById("catThreshold").value) || 80)
        ),
        hint: encodeCategoryBudgetMeta(catMeta.cleanHint, cur, rawCents, {
          excludeFromGlobalBudget,
        }),
      });
      haptic(12);
      closeModal();
    } catch (err) {
      btn.disabled = false;
      app.toast(formatErrorMessage(err), true);
    }
  });
}

// ============================================================================
// TIROIR PLEIN ÉCRAN : DÉTAIL D'UNE CATÉGORIE (HISTORIQUE + TRI)
// ============================================================================

export function openCategoryDetailModal(app, category) {
  const { group, members, categories, expenses, splits } = app.data;
  const baseCur = (group.base_currency || "CHF").toUpperCase();
  const dispCur = (app.displayCurrency || baseCur).toUpperCase();
  const canWrite = app.canWrite();
  const memberById = new Map(members.map((m) => [m.id, m]));
  const catById = new Map(categories.map((c) => [c.id, c]));
  const splitsByExp = new Map();
  for (const s of splits) {
    if (!splitsByExp.has(s.expense_id)) splitsByExp.set(s.expense_id, []);
    splitsByExp.get(s.expense_id).push(s);
  }

  const budgetObj =
    computeCategoryBudgets([category], expenses)[0] || {
      ...category,
      budgetCents: Math.trunc(Number(category.budget_cents) || 0),
      spentCents: 0,
      remainingCents: 0,
      pctRaw: 0,
      pctBar: 0,
      status: "neutral",
    };
  const catExpsAll = expenses.filter((e) => e.category_id === category.id);
  const cd = computeCategoryDisplay(budgetObj, catExpsAll, baseCur, dispCur, app.displayFxRate);

  let sortBy = "date_desc";

  const spentTxt = `${cd.spentIsApprox ? "≈ " : ""}${formatCents(cd.spentDisplayCents, dispCur)}`;
  const capTxt =
    budgetObj.budgetCents > 0
      ? `${cd.capIsApprox ? "≈ " : ""}${formatCents(cd.capDisplayCents, dispCur, {
          compact: true,
        })}`
      : "";
  const barColor =
    budgetObj.status === "over"
      ? "var(--rose)"
      : budgetObj.status === "warn"
      ? "var(--amber-vivid)"
      : category.color;

  const html = `
    <div class="form-stack">
      <div class="cat-detail-summary">
        <div class="cat-top" style="margin-bottom:4px">
          <div class="cat-label-wrap">
            <span class="swatch" style="background:${escapeHtml(category.color)}"></span>
            <span>${escapeHtml(category.label)}</span>
            ${
              cd.excludeFromGlobalBudget
                ? `<span class="badge badge-muted">Hors budget</span>`
                : ""
            }
          </div>
          <span class="badge badge-muted num">${catExpsAll.length} dépense${
    catExpsAll.length > 1 ? "s" : ""
  }</span>
        </div>
        <div class="budget-big-row" style="margin:4px 0 8px">
          <div class="budget-big-val num">${escapeHtml(spentTxt)}</div>
          ${
            capTxt
              ? `<span class="card-sub num">/ ${escapeHtml(capTxt)}${
                  cd.capIsApprox
                    ? ` (${escapeHtml(
                        formatCents(cd.capFixedCents, cd.capCurrency, { compact: true })
                      )})`
                    : ""
                }</span>`
              : `<span class="card-sub">Sans plafond</span>`
          }
        </div>
        ${
          budgetObj.budgetCents > 0
            ? `<div class="progress-track">
                <div class="progress-fill" style="width:${budgetObj.pctBar}%;background:${barColor}"></div>
              </div>`
            : ""
        }
        ${
          canWrite
            ? `<div class="btn-row" style="margin-top:10px">
                <button type="button" class="btn btn-primary btn-sm" id="catDetailAddExpBtn">+ Dépense</button>
                <button type="button" class="btn btn-sm" id="catDetailEditBtn">Éditer catégorie</button>
              </div>`
            : ""
        }
      </div>

      <div class="filter-bar" id="catDetailSortBar" role="group" aria-label="Tri des dépenses">
        <button type="button" class="chip active" data-cd-sort="date_desc">Récentes</button>
        <button type="button" class="chip" data-cd-sort="date_asc">Anciennes</button>
        <button type="button" class="chip" data-cd-sort="amount_desc">Plus grosses ↓</button>
        <button type="button" class="chip" data-cd-sort="amount_asc">Plus petites ↑</button>
      </div>

      <div class="exp-list" id="catDetailExpList"></div>
    </div>
  `;

  openModal(category.short_label || category.label, html, { fullMobile: true });

  const renderList = () => {
    const { items } = filterExpenses({
      expenses: catExpsAll,
      selectedMemberIds: [],
      selectedCategoryId: "all",
      searchQuery: "",
      sortBy,
      memberById,
      categoryById: catById,
    });
    const listEl = document.getElementById("catDetailExpList");
    if (!listEl) return;
    if (!items.length) {
      listEl.innerHTML = `<div class="empty-state">Aucune dépense dans cette catégorie.</div>`;
      return;
    }
    listEl.innerHTML = items
      .map((e) => app.renderExpenseCardHtml(e, memberById, catById, splitsByExp))
      .join("");
    listEl.querySelectorAll("[data-open-expense]").forEach((card) => {
      card.addEventListener("click", () => {
        const exp = expenses.find((x) => x.id === card.dataset.openExpense);
        if (exp) openExpenseModal(app, exp);
      });
    });
  };

  document.querySelectorAll("#catDetailSortBar [data-cd-sort]").forEach((btn) => {
    btn.addEventListener("click", () => {
      haptic(6);
      sortBy = btn.dataset.cdSort;
      document
        .querySelectorAll("#catDetailSortBar [data-cd-sort]")
        .forEach((b) => b.classList.toggle("active", b === btn));
      renderList();
    });
  });

  document.getElementById("catDetailAddExpBtn")?.addEventListener("click", () => {
    haptic(8);
    openExpenseModal(app, null, { defaultCategoryId: category.id });
  });

  document.getElementById("catDetailEditBtn")?.addEventListener("click", () => {
    haptic(8);
    openCategoryModal(app, category);
  });

  renderList();
}

// ============================================================================
// TIROIR : DÉPENSE RÉCURRENTE
// ============================================================================

export function openRecurringModal(app, rule = null) {
  const { group, members, categories } = app.data;
  const isEdit = Boolean(rule);
  const baseCur = group.base_currency || "CHF";
  const curVal = rule?.orig_currency || app.displayCurrency || baseCur;
  const fxVal = rule?.fx_rate ?? getSuggestedFxRate(curVal, baseCur);

  const catOpts = [
    `<option value="">Sans catégorie</option>`,
    ...categories.map(
      (c) =>
        `<option value="${escapeHtml(c.id)}" ${
          rule?.category_id === c.id ? "selected" : ""
        }>${escapeHtml(c.label)}</option>`
    ),
  ].join("");

  const payerOpts = members
    .map(
      (m) =>
        `<option value="${escapeHtml(m.id)}" ${
          (rule?.payer_member_id || members[0]?.id) === m.id ? "selected" : ""
        }>${escapeHtml(m.display_name)}</option>`
    )
    .join("");

  const curOpts = CURRENCIES.map(
    (c) => `<option value="${c.code}" ${c.code === curVal ? "selected" : ""}>${c.code}</option>`
  ).join("");

  const freqOpts = Object.entries(FREQUENCY_LABELS)
    .map(
      ([k, v]) =>
        `<option value="${k}" ${(rule?.frequency || "monthly") === k ? "selected" : ""}>${v}</option>`
    )
    .join("");

  const includedSet = new Set(
    rule?.split_config?.length
      ? rule.split_config.filter((x) => x.included !== false).map((x) => x.memberId)
      : members.map((m) => m.id)
  );

  const html = `
    <form id="recModalForm" class="form-stack">
      <div class="field">
        <label for="recTitle">Titre</label>
        <input type="text" id="recTitle" value="${escapeHtml(
          rule?.title || ""
        )}" placeholder="Loyer, Navigo…" required />
      </div>
      <div class="form-grid">
        <div class="field">
          <label for="recCat">Catégorie</label>
          <select id="recCat">${catOpts}</select>
        </div>
        <div class="field">
          <label for="recPayer">Payé par</label>
          <select id="recPayer">${payerOpts}</select>
        </div>
      </div>
      <div class="form-grid">
        <div class="field">
          <label for="recAmount">Montant</label>
          <div class="amount-row">
            <input type="text" inputmode="decimal" id="recAmount" value="${escapeHtml(
              rule ? (rule.amount_orig_cents / 100).toFixed(2) : ""
            )}" placeholder="0.00" required />
            <select id="recCurrency" style="width:86px">${curOpts}</select>
          </div>
        </div>
        <div class="field">
          <label for="recFx">Taux → ${escapeHtml(baseCur)}</label>
          <input type="text" inputmode="decimal" id="recFx" value="${escapeHtml(
            String(fxVal)
          )}" />
        </div>
      </div>
      <div class="form-grid">
        <div class="field">
          <label for="recFreq">Fréquence</label>
          <select id="recFreq">${freqOpts}</select>
        </div>
        <div class="field">
          <label for="recNextDate">Prochaine date</label>
          <input type="date" id="recNextDate" value="${escapeHtml(
            rule?.next_due_date || getLocalISODate()
          )}" required />
        </div>
      </div>
      <div class="field">
        <label>Participants</label>
        <div class="btn-row">
          ${members
            .map(
              (m) => `
            <label class="chip" style="display:inline-flex;align-items:center;gap:6px">
              <input type="checkbox" class="rec-member-cb" value="${escapeHtml(m.id)}" ${
                includedSet.has(m.id) ? "checked" : ""
              } style="width:16px;height:16px;min-height:16px" />
              <span>${escapeHtml(m.display_name)}</span>
            </label>`
            )
            .join("")}
        </div>
      </div>
      <div class="btn-row">
        <button type="submit" class="btn btn-primary" style="flex:1" id="recSaveBtn">
          ${isEdit ? "Enregistrer" : "Créer"}
        </button>
        ${
          isEdit
            ? `<button type="button" class="btn btn-danger" id="recDelBtn">Supprimer</button>`
            : ""
        }
      </div>
    </form>
  `;

  openModal(isEdit ? "Récurrence" : "Nouvelle récurrence", html);

  document.getElementById("recCurrency").addEventListener("change", (e) => {
    document.getElementById("recFx").value = String(
      getSuggestedFxRate(e.target.value, baseCur)
    );
  });

  document.getElementById("recDelBtn")?.addEventListener("click", async () => {
    if (!confirm(`Supprimer « ${rule.title} » ?`)) return;
    try {
      await app.handleDeleteRecurring(rule);
      closeModal();
    } catch (err) {
      app.toast(formatErrorMessage(err), true);
    }
  });

  document.getElementById("recModalForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const amountOrigCents = parseAmountToCents(document.getElementById("recAmount").value);
    const origCurrency = document.getElementById("recCurrency").value;
    const fxRate =
      origCurrency === baseCur
        ? 1
        : Number(String(document.getElementById("recFx").value).replace(",", "."));
    const selectedIds = Array.from(document.querySelectorAll(".rec-member-cb:checked")).map(
      (el) => el.value
    );
    if (amountOrigCents <= 0 || !fxRate || fxRate <= 0 || selectedIds.length === 0) {
      app.toast("Vérifie les champs.", true);
      return;
    }

    const btn = document.getElementById("recSaveBtn");
    btn.disabled = true;
    try {
      await app.handleSaveRecurring({
        id: rule?.id || null,
        title: document.getElementById("recTitle").value.trim(),
        category_id: document.getElementById("recCat").value || null,
        payer_member_id: document.getElementById("recPayer").value,
        amount_orig_cents: amountOrigCents,
        orig_currency: origCurrency,
        fx_rate: fxRate,
        split_mode: "equal",
        split_config: selectedIds.map((memberId) => ({
          memberId,
          included: true,
          value: 1,
        })),
        frequency: document.getElementById("recFreq").value,
        next_due_date: document.getElementById("recNextDate").value,
        end_date: rule?.end_date || null,
        is_active: true,
        notes: rule?.notes || "",
      });
      haptic(12);
      closeModal();
    } catch (err) {
      btn.disabled = false;
      app.toast(formatErrorMessage(err), true);
    }
  });
}


// ============================================================================
// TIROIR : TAUX D'AFFICHAGE CHF ↔ EUR (ne modifie jamais les dépenses figées)
// ============================================================================

export function openDisplayFxModal(app) {
  const html = `
    <form id="displayFxModalForm" class="form-stack">
      <div class="field">
        <label for="dfxRate">Taux d'affichage (1 € = ? CHF)</label>
        <input
          type="text"
          inputmode="decimal"
          class="num"
          id="dfxRate"
          value="${escapeHtml(String(app.displayFxRate))}"
          placeholder="Ex. 0.951"
          required
        />
        <span class="card-sub">
          Référence actuelle : ${escapeHtml(formatDateFR(app.displayFxUpdatedAt))} · Sert uniquement à convertir l'affichage global CHF/EUR. Les dépenses déjà enregistrées gardent leur taux figé.
        </span>
      </div>
      <div class="btn-row">
        <button type="button" class="btn" id="dfxResetBtn">Par défaut (0.932)</button>
        <button type="submit" class="btn btn-primary" style="flex:1">Enregistrer</button>
      </div>
    </form>
  `;

  openModal("Taux d'affichage", html);

  const input = document.getElementById("dfxRate");
  document.getElementById("dfxResetBtn")?.addEventListener("click", () => {
    haptic(6);
    input.value = "0.932";
  });

  document.getElementById("displayFxModalForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const val = Number(String(input.value).replace(",", "."));
    if (!Number.isFinite(val) || val <= 0) {
      app.toast("Taux invalide", true);
      return;
    }
    haptic(10);
    app.updateDisplayFxRate(val);
    closeModal();
  });
}
