# Supson pilot: catalog, VAT, manual stock counting and operations reports

These are pilot capabilities. No Loyverse account or live catalog was accessed or changed, and no real VAT registration, rate, or invoice specification was assumed.

## Catalog permissions and changes

- Owner and Manager can administer the organization catalog. Other staff can view it only with `catalog.view`. Catalog data and price lists are shared within the organization, not independently priced by branch.
- Products can be marked sold out without deleting them. Orders reject a sold-out product server-side. Each product can supply optional, priced modifiers; order requests submit modifier IDs, and the server stores the modifier labels/prices and optional notes when the line is created.
- Product and price-list PATCH requests require the current version. Product and price changes record before/after values for the fields relevant to the menu.
- Categories, products, variants, and price-list items support `page` (one-based) and `limit` (1–500, default 100). Responses retain `data` and include `nextPage`, or `null` at the end.

## Importing a Loyverse Item List

Use the store's Item List CSV, not a menu PDF or sales history export. See [Loyverse's field guide](https://help.loyverse.com/help/importing-and-exporting). This importer reads up to 500 variants per file and expects fixed LAK prices. It accepts ordinary entries and variants under a shared handle; it keeps SKU/barcode references and supported single-store availability. It rejects duplicate SKUs/barcodes, repeated product names across distinct groups, variable prices, weight-based items, composites, ambiguous multi-store prices/availability, and mixed availability within one product group. It does not import images, costs, starting counts, taxes, recipes, or modifiers. Review those separately.

1. `POST /api/v1/catalog/loyverse/preview` with `{"csv":"..."}`. Review names, prices, categories and the returned errors. A successful preview returns a one-time token valid for 20 minutes for that staff account and exact CSV.
2. `POST /api/v1/catalog/loyverse/import` with the same CSV and `previewToken` only after review. Apply rechecks collisions and commits the file atomically. It never overwrites existing items.
3. Configure category-to-kitchen routing and explicitly classify taxable products before selling them. Do not assume historical menu prices or availability are current.

## VAT and inventory

- Owner-only `GET/POST /api/v1/catalog/vat-settings`. Initial status is `PENDING`, distinct from declaring the business not registered. The client supplies an explicit calendar date and (for `INCLUSIVE` / `EXCLUSIVE`) a percentage; there is no preset rate. Prior dates cannot be backdated. Later rules apply to new order lines; the rate and included-price choice captured on existing order lines are not changed by edits to settings.
- `GET/PATCH /api/v1/catalog/stock-settings` stores `{enabled:boolean}`. Disabled by default. While off, Supson rejects creating and posting manual stock counts; the existing stock history is preserved. This does not enable or disable receiving, transfers or adjustments, and does not imply sale-based or recipe-based stock deduction.

## Operational reporting

`GET /api/v1/reports/operations?locationId=...&from=YYYY-MM-DD&to=YYYY-MM-DD` returns a branch's daily gross paid sales, discounts and tax, separate tender receipts and returns, popular items, settlement-hour distribution, completed-portion kitchen prep duration, and refund detail. The inclusive range is limited to 31 days. Modern transactions use Supson's register business date; legacy rows without snapshots use local settlement date. Kitchen duration uses paired start/ready events and the local ready date. A mixed payment does not add a second paid bill. A fully discounted bill is counted if it has a settlement receipt, even though no funds were collected. Sale totals are before refund; tender refunds are separate. Cost/profit is unavailable until per-transaction cost snapshots exist and the placeholder is owner-only.

## Evidence

Unit coverage: `bun test tests/pilot-catalog.test.ts`. Fresh disposable PostgreSQL coverage: `bash scripts/pilot-v2-acceptance.sh catalog` (VAT permissions/effective dates, CSV preview/apply/reuse, sold-out/modifiers, count gate). The comprehensive restaurant workflow and mixed-tender report checks are covered by `bash scripts/pilot-v2-acceptance.sh v2`.
