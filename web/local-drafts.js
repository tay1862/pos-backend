// Unsent waiter cart only. Never replay submissions, payments, or refunds.
const PREFIX = "supson.unsent.v1:";
const MAX_AGE = 12 * 60 * 60 * 1000;
const ORDER_TYPES = new Set(["DINE_IN", "TAKEAWAY"]);
function draftKey({ organizationId, userId, locationId } = {}) {
  const parts = [organizationId, userId, locationId];
  return parts.every((part) => typeof part === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(part))
    ? PREFIX + parts.join(":") : null;
}
function normalize(record) {
  if (!record || typeof record !== "object") return null;
  const { label = "", orderType = "DINE_IN", items } = record;
  if (typeof label !== "string" || label.length > 120 || !ORDER_TYPES.has(orderType) ||
    !Array.isArray(items) || items.length > 80) return null;
  const sanitized = [];
  for (const item of items) {
    if (!item || typeof item.productVariantId !== "string" ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(item.productVariantId)) return null;
    const quantity = String(item.quantity ?? "");
    if (!/^[1-9][0-9]{0,2}$/.test(quantity)) return null;
    const note = typeof item.note === "string" ? item.note.slice(0, 500) : undefined;
    const modifierOptionIds = Array.isArray(item.modifierOptionIds)
      ? [...new Set(item.modifierOptionIds.filter((id) => typeof id === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(id)))].slice(0, 30)
      : undefined;
    sanitized.push({ productVariantId: item.productVariantId, quantity, note, modifierOptionIds });
  }
  return { label, orderType, items: sanitized };
}
export function readLocalDraft(scope) {
  try {
    const key = draftKey(scope);
    if (!key) return null;
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const record = JSON.parse(raw);
    const now = Date.now();
    const draft = normalize(record);
    if (!draft || !Number.isSafeInteger(record.savedAt) || record.savedAt > now || now - record.savedAt > MAX_AGE) {
      localStorage.removeItem(key);
      return null;
    }
    return { ...draft, savedAt: record.savedAt };
  } catch {
    return null;
  }
}
export function writeLocalDraft(scope, draft) {
  try {
    const key = draftKey(scope);
    const record = normalize(draft);
    if (!key || !record) return false;
    if (!record.items.length) return clearLocalDraft(scope);
    localStorage.setItem(key, JSON.stringify({ ...record, savedAt: Date.now() }));
    return true;
  } catch {
    return false;
  }
}
export function clearLocalDraft(scope) {
  try {
    const key = draftKey(scope);
    if (!key) return false;
    localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
