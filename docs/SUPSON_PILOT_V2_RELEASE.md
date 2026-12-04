# Supson POS Pilot V2 release notes

This is a test release, not approval to collect live money. Run locally against a separate, disposable PostgreSQL database before onboarding staff to any server. Web app: `/pos/`. Backend: Bun, Hono, TypeScript, Drizzle and PostgreSQL. Phone and kitchen UI remain PWA; Android Bluetooth printing uses the separate Supson Print 0.3.0-pilot APK.

## Setup order

1. Back up and run the new migrations against a disposable copy. Legacy Cashier staff are not promoted to Manager. The Owner reviews existing staff and assigns branch, duties and applicable station rights. Kitchens may view all queues in their branch but cannot change unassigned stations.
2. Set category-to-station routing before service. Missing routing fails the dispatch visibly without sending a partial round. Confirm no ticket label requires a fixed table map.
3. Set one eligible Manager account per branch for printer access, then turn on printing in the browser on the designated Android. Install the matching APK and pair the Bluetooth printer. Attach a supported same-origin receipt logo if wanted.
4. Try simulated cash, transfer and mixed tender. A transfer is manually verified and recorded; Supson does not issue a bank transfer. The pilot refund reverses the original recorded tender legs. Confirm this policy with the restaurant before live use.
5. Reconcile the opening float, drawer cash movements, payments and refunds at the end of the business day. Corrections retain the original record. Test a restore into a separate cluster before a real rollout.

## Verification

- `bun run typecheck && bun test && bun run build` checks the application and pure invariants.
- `bash scripts/pilot-postgres.sh` exercises role separation, Lao ticket, kitchen portions, cash and receipts on PostgreSQL. Browser smoke is enabled with `SUPSON_PILOT_BROWSER=1`. This runner also supports restore into a different temporary PostgreSQL cluster.
- `bash scripts/pilot-v2-acceptance.sh v2` covers the 3-station, mixed-tender day. `finance` adds split allocation, duplicate-safe payment, refunds, close and production VAT guard; `catalog` adds staged VAT, manual stock switch and CSV preview/import. For V2 phone-browser mixed checkout and close use `SUPSON_PILOT_V2_BROWSER=1`.
- `bash android-print/run-tests.sh` verifies the encoded receipt/profile/preview protocol; it cannot check paper or auto-cut. See the [20-question evidence checklist](SUPSON_PILOT_V2_ACCEPTANCE.md).

## Not ready for live use

- The restaurant VAT status is still unknown. Rates must not be assumed. In production mode a pending policy blocks payment; amounts in test receipts are not tax advice or real transactions.
- Ready notices include a central in-app list and best-effort foreground sound/vibration. Background Web Push/locked-screen delivery is not implemented. Real iPhone and Android notice behavior must be tested in the restaurant.
- Bluetooth Classic printing, Lao glyphs and cutter output still need witnessed paper tests on the DPDA M804. The APK does not assert that queued bytes printed successfully. Leave auto-cut off until the real paper test passes.
- Offline keeps an unsent cart briefly on the same browser/account/branch. It does not authorize sale, payment, cross-device routing or unattended replay without a reachable server.
- Stock switch enables manual counting; there is no automatic recipe depletion. Profit needs actual cost data. Test the production catalog separately with the current Loyverse Item List CSV when available; do not import the synthetic fixture or past sales.
- Do not merge into main or switch from Loyverse based solely on the automated evidence.
