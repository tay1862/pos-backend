const MAX_ROWS = 500;
export const MAX_CSV_LENGTH = 500_000;

type ImportRow = {
  row: number;
  sku: string;
  handle: string;
  name: string;
  category: string;
  description: string;
  barcode: string;
  optionLabel: string;
  price: string;
  available: boolean;
};
export type CsvIssue = { row: number; message: string };

export function catalogIdentity(value: string) {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

function readRecords(s: string): string[][] {
  if (s.length > MAX_CSV_LENGTH || s.includes("\0")) throw new Error("CSV is too large or contains invalid characters.");
  s = s.replace(/^\uFEFF/u, "");
  const records: string[][] = [];
  let row: string[] = [];
  let field = "";
  let mode: "start" | "plain" | "quoted" | "after" = "start";
  const addField = () => { row.push(field); field = ""; mode = "start"; };
  const addRow = () => {
    addField();
    if (row.some((value) => value.trim())) records.push(row);
    row = [];
    if (records.length > MAX_ROWS + 1) throw new Error("Import at most 500 variants at a time.");
  };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (mode === "quoted") {
      if (ch !== '"') field += ch;
      else if (s[i + 1] === '"') { field += '"'; i++; }
      else mode = "after";
      continue;
    }
    if (ch === ",") { addField(); continue; }
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      addRow();
      continue;
    }
    if (mode === "after") throw new Error("Unexpected text after a quoted field.");
    if (ch === '"') {
      if (mode !== "start") throw new Error("Unexpected quote in a field.");
      mode = "quoted";
    } else {
      field += ch;
      mode = "plain";
    }
  }
  if (mode === "quoted") throw new Error("A quoted field is missing its closing quote.");
  if (row.length || field || mode === "after") addRow();
  return records;
}

// Source: Loyverse's Item List CSV help. This does not import adjustments,
// nested recipes, per-store prices/availability, supplier costs, or tax flags.
export function parseLoyverseCsv(input: string): { rows: ImportRow[]; errors: CsvIssue[] } {
  let records: string[][];
  try { records = readRecords(input); }
  catch (error) { return { rows: [], errors: [{ row: 0, message: (error as Error).message }] }; }
  const [header = [], ...recordsForItems] = records;
  const columns = header.map(catalogIdentity);
  const issues: CsvIssue[] = [];
  const headerError = (message: string) => issues.push({ row: 1, message });
  if (new Set(columns).size !== columns.length) headerError("CSV headers must be unique.");
  for (const name of ["sku", "name"]) if (!columns.includes(name)) headerError(`Missing ${name} column.`);
  const storePriceColumns = columns.filter((h) => /^price\s*\[/u.test(h));
  const storeAvailabilityColumns = columns.filter((h) => /^available for sale\s*\[/u.test(h));
  if (storePriceColumns.length > 1 || storeAvailabilityColumns.length > 1) {
    headerError("This importer needs a single-store Item List. Do not flatten different store prices or availability.");
  }
  const priceColumns = [...storePriceColumns, "price", "default price"].filter((h) => columns.includes(h));
  const availabilityColumns = [...storeAvailabilityColumns, "available for sale"].filter((h) => columns.includes(h));
  if (!priceColumns.length) headerError("Missing Price or Default price column.");
  if (!recordsForItems.length) headerError("CSV has no items.");
  if (issues.length) return { rows: [], errors: issues };

  const rows: ImportRow[] = [];
  const skus = new Set<string>(), barcodes = new Set<string>();
  const products = new Map<string, { row: number; name: string; category: string; description: string; available: boolean; options: Set<string> }>();
  const names = new Map<string, string>();
  for (const [index, fields] of recordsForItems.entries()) {
    const row = index + 2;
    const err = (message: string) => issues.push({ row, message });
    if (fields.length !== columns.length) { err("Field count differs from the CSV header."); continue; }
    const get = (name: string) => (fields[columns.indexOf(name)] ?? "").trim();
    const sku = get("sku"), handle = get("handle"), barcode = get("barcode");
    const groupKey = handle ? `handle:${catalogIdentity(handle)}` : `row:${row}`;
    const group = products.get(groupKey);
    // A Loyverse export writes shared item fields on the first row for a handle.
    // Resolve only known shared fields; never carry over variant SKU, options or prices.
    const name = get("name") || group?.name || "";
    const category = get("category") || group?.category || "";
    const description = get("description") || group?.description || "";
    const price = priceColumns.map(get).find(Boolean) ?? "";
    const availability = availabilityColumns.map(get).find(Boolean)?.toUpperCase() ?? "";
    if (!sku || sku.length > 80) err("SKU is required and limited to 80 characters.");
    if (!name || name.length > 160) err("Item name is required and limited to 160 characters.");
    if (barcode.length > 80 || handle.length > 160 || category.length > 160 || description.length > 2000) err("Barcode, handle, category, or description is too long.");
    if (!/^\d{1,14}(?:\.\d{1,6})?$/u.test(price) || !/[1-9]/u.test(price)) err("Enter a fixed positive price without currency or separators.");
    if (availability && availability !== "Y" && availability !== "N") err("Availability must be Y or N.");
    if (get("sku of included item") || get("quantity of included item") || get("sold by weight").toUpperCase() === "Y") {
      err("Composite and weight-based items need manual review.");
    }
    const options: string[] = [];
    for (const n of [1, 2, 3]) {
      const label = get(`option ${n} name`), value = get(`option ${n} value`);
      if (Boolean(label) !== Boolean(value)) err(`Option ${n} must have a name and a value.`);
      if (label && value) options.push(`${label}: ${value}`);
    }
    const optionLabel = options.join(" / ");
    if (optionLabel && !handle) err("Variant rows need a shared item handle.");
    if (optionLabel.length > 160) err("Combined variant name is too long.");
    const skuKey = catalogIdentity(sku), barcodeKey = catalogIdentity(barcode), nameKey = catalogIdentity(name);
    if (skuKey && skus.has(skuKey)) err("Duplicate SKU.");
    if (barcodeKey && barcodes.has(barcodeKey)) err("Duplicate barcode.");
    skus.add(skuKey);
    if (barcodeKey) barcodes.add(barcodeKey);
    if (names.has(nameKey) && names.get(nameKey) !== groupKey) err("Repeated item name with another SKU/handle; verify this is not a duplicate menu entry.");
    names.set(nameKey, groupKey);
    const available = availability ? availability !== "N" : (group?.available ?? true);
    if (group) {
      if (group.name !== name || group.category !== category || group.description !== description) err("Rows sharing an item handle must agree on name, category and description.");
      if (group.available !== available) err("Mixed availability for variants must be reviewed before import.");
      if (!optionLabel || group.options.has("") || group.options.has(catalogIdentity(optionLabel))) err("Item handle repeats a variant option or has no variant options.");
      group.options.add(catalogIdentity(optionLabel));
    } else {
      products.set(groupKey, { row, name, category, description, available, options: new Set([catalogIdentity(optionLabel)]) });
    }
    rows.push({ row, sku, name, handle, category, description, barcode, optionLabel, price, available });
  }
  return { rows, errors: issues };
}
