import { describe, expect, test } from "bun:test";
import { parseLoyverseCsv } from "../src/modules/catalog/loyverse";
import { validCalendarDate, vatFractionFromPercent } from "../src/modules/catalog/pilot";

describe("Loyverse catalog import validation", () => {
  test("accepts BOM, Lao names, quoted commas/newlines, true variants and one-store overrides", () => {
    const csv = [
      "\uFEFFHandle,SKU,Name,Category,Description,Option 1 name,Option 1 value,Default price,Price [Kanghan],Available for sale [Kanghan]",
      'latte,A1,ລາເຕ້,ຄາເຟ່,"Line one, more\nline two",Temp,Hot,40000,42000,N',
      'latte,A2,ລາເຕ້,ຄາເຟ່,"Line one, more\nline two",Temp,Iced,50000,,N'
    ].join("\r\n");
    const data = parseLoyverseCsv(csv);
    expect(data.errors).toEqual([]);
    expect(data.rows.map(({ price, optionLabel, available }) => [price, optionLabel, available]))
      .toEqual([["42000", "Temp: Hot", false], ["50000", "Temp: Iced", false]]);
    expect(data.rows[0]?.description).toBe("Line one, more\nline two");
  });

  test("inherits shared fields on sparse Loyverse variant rows, keeping variant data distinct", () => {
    const { rows, errors } = parseLoyverseCsv([
      "Handle,SKU,Name,Category,Description,Barcode,Option 1 name,Option 1 value,Default price,Available for sale [Kanghan]",
      "milk,A1,ນົມສົດ,ຄາເຟ່,Fresh milk,101,Temp,Iced,45000,N",
      "milk,A2,,,,102,Temp,Blended,55000,"
    ].join("\n"));
    expect(errors).toEqual([]);
    expect(rows.map(({ name, category, description, sku, barcode, price, optionLabel, available }) =>
      [name, category, description, sku, barcode, price, optionLabel, available])).toEqual([
      ["ນົມສົດ", "ຄາເຟ່", "Fresh milk", "A1", "101", "45000", "Temp: Iced", false],
      ["ນົມສົດ", "ຄາເຟ່", "Fresh milk", "A2", "102", "55000", "Temp: Blended", false]
    ]);
  });

  test("does not infer variant-specific data or permit conflicting shared values", () => {
    const { errors } = parseLoyverseCsv([
      "Handle,SKU,Name,Category,Option 1 name,Option 1 value,Price,Available for sale",
      "milk,A1,Milk,Cafe,Temp,Iced,45000,N",
      "milk,A1,,Kitchen,,Blended,,Y",
      "tea,A3,,,Temp,Iced,45000,Y"
    ].join("\n"));
    expect(errors.map(({ row, message }) => [row, message])).toEqual(expect.arrayContaining([
      [3, expect.stringContaining("fixed positive price")],
      [3, expect.stringContaining("Option 1 must have a name and a value")],
      [3, expect.stringContaining("Duplicate SKU")],
      [3, expect.stringContaining("must agree on name, category and description")],
      [3, expect.stringContaining("Mixed availability")],
      [4, expect.stringContaining("Item name is required")]
    ]));
  });

  test("blocks repeated menu entries, duplicate SKUs and invalid prices without changing them", () => {
    const { errors } = parseLoyverseCsv("SKU,Name,Category,Price\na,ປີ້ງໄກ່,Recommended,115000\nA,ປີ້ງໄກ່,Kitchen,0");
    expect(errors.map((error) => error.message)).toEqual(expect.arrayContaining([
      expect.stringContaining("fixed positive price"), expect.stringContaining("Duplicate SKU"), expect.stringContaining("Repeated item name")
    ]));
  });

  test("rejects multiple stores, unclosed quotes and unsupported weight/composite fields", () => {
    expect(parseLoyverseCsv("SKU,Name,Price [A],Price [B]\n1,Lao,2,3").errors[0]?.message).toContain("single-store");
    expect(parseLoyverseCsv('SKU,Name,Price\n1,"Lao,2').errors[0]?.message).toContain("closing quote");
    expect(parseLoyverseCsv("SKU,Name,Price,Sold by weight\n1,Lao,2,Y").errors[0]?.message).toContain("weight-based");
  });
});

describe("VAT rule input", () => {
  test("converts an explicit percentage to a precise stored fraction", () => {
    expect(vatFractionFromPercent("10")).toBe("0.100000");
    expect(vatFractionFromPercent("7.1234")).toBe("0.071234");
    expect(vatFractionFromPercent("0.0001")).toBe("0.000001");
  });
  test("rejects invalid dates instead of allowing calendar rounding", () => {
    expect(validCalendarDate("2026-02-29")).toBe(false);
    expect(validCalendarDate("2028-02-29")).toBe(true);
    expect(validCalendarDate("2026-2-09")).toBe(false);
    expect(validCalendarDate("0000-01-01")).toBe(false);
  });
});
