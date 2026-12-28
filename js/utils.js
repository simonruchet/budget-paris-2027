export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function haptic(ms = 10) {
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(ms);
    }
  } catch (_) {}
}

export function formatDateFR(isoDate) {
  if (!isoDate) return "";
  const parts = String(isoDate).slice(0, 10).split("-");
  if (parts.length !== 3) return isoDate;
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString("fr-CH", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export function formatDateTimeFR(isoTs) {
  if (!isoTs) return "";
  const d = new Date(isoTs);
  if (Number.isNaN(d.getTime())) return isoTs;
  return d.toLocaleString("fr-CH", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function debounce(fn, delayMs = 250) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delayMs);
  };
}

export function generateUuid() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) {
    // Fallback below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch (_) {
    return false;
  }
}

export function slugify(text) {
  return String(text || "cat")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "cat-" + Date.now().toString(36);
}

/**
 * Compresse les photos lourdes prises sur smartphone avant upload vers Supabase Storage.
 * Laisse les PDF et petits fichiers intacts.
 */
export async function compressReceiptFile(file) {
  if (!file) return null;
  if (file.type === "application/pdf" || !file.type.startsWith("image/")) {
    return file;
  }
  if (file.size <= 450 * 1024) {
    return file;
  }
  return new Promise((resolve) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const maxDim = 1440;
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const ratio = Math.min(maxDim / width, maxDim / height);
        width = Math.round(width * ratio);
        height = Math.round(height * ratio);
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => {
          if (!blob || blob.size >= file.size) {
            resolve(file);
            return;
          }
          const cleanName = (file.name || "justificatif").replace(/\.[^.]+$/, "") + ".jpg";
          resolve(new File([blob], cleanName, { type: "image/jpeg" }));
        },
        "image/jpeg",
        0.8
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };
    img.src = objectUrl;
  });
}

export function formatErrorMessage(err) {
  const msg = String(err?.message || err || "Erreur inconnue");
  if (msg.includes("CONFLICT_VERSION")) {
    return "Conflit détecté : un autre membre a modifié cette dépense entre-temps. Les données viennent d'être actualisées.";
  }
  if (msg.includes("FORBIDDEN")) {
    return "Action non autorisée pour votre rôle dans ce groupe.";
  }
  if (msg.includes("LAST_ADMIN")) {
    return "Impossible de retirer ou rétrograder le dernier administrateur du groupe.";
  }
  if (msg.includes("INVITE_NOT_FOUND")) {
    return "Code d'invitation introuvable. Vérifiez l'orthographe du code.";
  }
  if (msg.includes("SPLIT_SUM_MISMATCH")) {
    return "Incohérence de répartition : la somme des parts ne correspond pas au total.";
  }
  if (msg.includes("Invalid login credentials")) {
    return "E-mail ou mot de passe incorrect.";
  }
  if (msg.includes("Email not confirmed")) {
    return "Veuillez confirmer votre adresse e-mail via le lien reçu avant de vous connecter.";
  }
  if (msg.includes("Failed to fetch") || msg.includes("NetworkError")) {
    return "Connexion réseau indisponible. Vérifiez votre accès internet et réessayez.";
  }
  return msg.replace(/^[A-Z_]+:\s*/, "");
}
