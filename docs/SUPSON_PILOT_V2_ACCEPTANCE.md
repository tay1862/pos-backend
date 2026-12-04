# Supson POS Pilot V2 acceptance

**Scope:** Lao-first PWA with the existing Android Print companion. Test with disposable data only. A requested behavior, a code review, and an automated pass are distinct; neither proves a live VAT configuration, device performance, or operating effectiveness. No production import or migration during acceptance.

| No. | Confirmed requirement | Required evidence |
| --- | --- | --- |
| 01 | One person can hold several duties on a single personal account. | Owner assigns waiter and kitchen duties to one staff account. Exercise both permitted actions using one login and confirm audit actor is unchanged. |
| 02 | Owner manages staff accounts and grants; Manager cannot provision staff. | Owner invites/deactivates; Manager API receives denial for both actions. Verify both management UI and API. |
| 03 | Waiters can see and add to one another’s open tickets in the same branch. | Waiter B adds to Waiter A’s ticket. Rename its manual table label; ticket ID, dispatched portions and prior status remain. Verify another branch cannot access it. |
| 04 | Manager can create/edit menu, change prices and mark items sold out. | Change a price and mark an item unavailable. Confirm unavailable items cannot be newly ordered and existing paid receipts do not change. |
| 05 | Kitchen, bar and café can read each other’s queue but only edit assigned stations. | Accounts at different stations see the same ticket; only an assigned account can advance the selected station’s portions. Verify direct API authorization as well as button state. Shared device sign-in behavior is not yet decided. |
| 06 | Dine-in and takeaway only. | Open a manual-label dine-in ticket and a takeaway ticket. No delivery selection. Takeaway numbering/naming is not yet prescribed. |
| 07 | Optional modifiers only for configured dishes, plus a free note. | Configure a dish with one priced add-on; verify the final amount and KDS detail. A second dish displays no empty modifier picker and still accepts a note. |
| 08 | Only Manager or Owner can cancel a sent item, with confirmation. | Waiter is denied; Manager sees confirmation, supplies reason, and cancellation is reflected in the KDS and bill without erasing the original event. |
| 09 | Category routes configure which of kitchen, café and bar receives items. | Send an order spanning all three using setup below. Missing routes must be surfaced, never silently dropped. Real menu-to-station rules have not yet been supplied. |
| 10 | Ready notice to all waiters; sound, vibration and alerts expected. | Two staff phones receive the same dish-ready event. On actual iOS/Android test focused/locked states, muted/Focus modes, permissions blocked, repeated notifications and reconnect; confirm in-app Ready list remains usable. |
| 11 | Split into two bills or move an open ticket; no merge. Orders show rounds. | Split and pay one bill while retaining the other; original items, totals and KDS state still reconcile. Rename/move via existing ticket, and see round numbers after retry. |
| 12 | Manager may discount or comp. | Apply a documented discount as Manager, confirm original and discounted amounts plus reason in audit/report, and deny waiter. Discount type/limits still to confirm. |
| 13 | One receiving bank account, manual transfer confirmation, no mandatory reference. Also accepts cash and mixed tender. | Pay exact cash/transfer mixture below. Check both amounts reconcile, balance is exact, no API call to a bank, and duplicate confirmation does not create extra payment. |
| 14 | Full refund only, with reason and confirmation. Wrong dishes cancelled before payment. | Test paid-bill full refund, retry it, and verify no over-refund and no partial-refund UI. Pilot default uses prior tender legs if enabled; live refund tender policy still to confirm. |
| 15 | 80 mm basic receipt with logo, shop details, label and receiver. | Reopen receipt from a fresh session and compare amounts and Lao combining marks on paper. Ask separately whether a pre-payment check should also print. See physical checklist below. |
| 16 | Opening cash and drawer cash additions/removals. | Enter float 50,000, addition 20,000 and removal 10,000 with reason; verify computed cash below. |
| 17 | Manager or Owner may correct one daily closing record, retaining history. | Close once, reject a duplicate under different key, then append a correction with reason. Original actual amounts and actors remain visible. |
| 18 | Sales, popular items, peak times, discounts/refunds, prep timing and profit reporting. | Tie known order/payment/refund to selected business day and test missing-cost behavior. Profit must not invent a cost; default Owner-only access until Manager access is decided. |
| 19 | Stock counting/decrement opt-in, no recipe depletion, future Loyverse Menu Item List import. | Default off. Test preview/import with synthetic CSV only; unknown variants, duplicates and missing prices flagged. Check production SKU/price/availability against the current Item List or explicit owner confirmation; do not import historical sales by default. |
| 20 | Basic outage behavior. | Turn off WAN/server and then Wi-Fi separately. At most keep a local unsent draft, visibly distinguish draft from accepted order, and check retry after reconnection. Do not finalize payments or imply cross-device KDS when the server is unreachable. Record any weaker behavior explicitly. |

## Reproducible three-station staging order

Use dummy IDs and two synthetic waiter accounts. Values below are historical menu examples, **not live prices or tax guidance**. Do not import the duplicated recommendations or fresh-milk prices that conflict. Start with an explicitly simulated no-tax arithmetic run; do not default the real restaurant’s legal VAT status to exempt or zero.

1. Create a manual dine-in label `ໂຕະ 07`. Round 1: send two separate portions of `ຕົ້ມຍຳກຸ້ງ` at ₭115,000 each, with `ນ້ຳໃສ`, to kitchen; send iced `ອາເມລິກາໂນ້` at ₭40,000 to café. Round 2: have the second waiter add `ເບຍລາວປ໋ອງໃຫຍ່` at ₭25,000 to bar. Repeating the dispatch key must not issue another round.
2. Mark exactly one soup ready while the other remains in progress. Confirm café sees it but cannot change it. Rename the ticket `ໂຕະ 12`, confirm the kitchen receives that label without redispatch or reset.
3. Issue one bill for ₭295,000. Record ₭100,000 cash and ₭195,000 simulated transfer. Reject an unconfirmed transfer and an incorrect sum. Retrying the successful checkout key must return the same two payment IDs; the day still counts one paid bill. View the receipt in a fresh Manager login.
4. With opening ₭50,000, cash in ₭20,000 and cash out ₭10,000, expected drawer cash is ₭160,000; expected transfer is ₭195,000. Close with actual cash ₭159,000 and note the ₭1,000 shortage. Save a correction with an actual amount of ₭160,000 and a reason; retain the original record. Test the refund scenario on a separate dedicated bill/day or before a separate close to avoid changing the expected values above.

## Physical sign-off

- **Printer:** Designated Manager Android and actual DPDA M804 80 mm with Bluetooth. Start with auto-cut off. Check pairing, English/Lao text, Lao vowel and tone placement, totals/tenders, print and authorized reprint. Try accidental repeat, Bluetooth off, out of paper and reconnect; do not infer printed status from socket write alone. Enable the correct cut profile only after owner-supervised test and confirm cut physically. Never record “all printers supported.”
- **Notifications:** At least one physical iPhone and Android staff device. Add iPhone PWA to Home Screen and grant notifications. Record tablet/phone OS, state (foreground/locked), notification permissions, notification text, sound, vibration, whether both waiters received it, and Ready-list behavior.
- **Operating controls:** Review Owner/Manager access separation, staging/production isolation, backup restore, and review external deployment/audit-log retention controls. Temporary cluster tests do not prove production ITGC.
- **Release gate:** Store commit, test IDs, timestamps, screenshots or redacted outputs, actual/expected result, owner, severity and retest. Mark a requirement passing only for the tested environment. Keep Loyverse available until an owner-approved on-site pilot and rollback test pass.

## Automated acceptance command

From a checkout with Bun and dependencies installed:

```sh
bun install --frozen-lockfile
bash scripts/pilot-v2-acceptance.sh
bash scripts/pilot-v2-acceptance.sh finance
bash scripts/pilot-v2-acceptance.sh catalog
```

Each invocation creates and removes its own local PostgreSQL 16 test cluster; it does not read a deployed database URL. To use an installed PostgreSQL 16, set `SUPSON_PILOT_PG_BIN` to the directory containing `initdb` and `pg_ctl`. The Linux x64 fallback downloads pinned embedded PostgreSQL. `SUPSON_PILOT_V2_PG_PORT` changes the loopback port from 55442.

Test file: `tests/pilot-v2.acceptance.test.ts`. It exercises the actual Hono HTTP entry point with real PostgreSQL and synthetic accounts. It covers shared-ticket and branch-scoped permissions, assigned-station actions, dispatch rounds and idempotency, independent kitchen portions, Lao ticket rename, the exact mixed-tender values above, separate receipt access, cash movements and close correction, and sales/tender reporting. A second disposable branch exercises a two-bill split without settling the other bill and rejects either a partial or unconfirmed refund. A confirmed full mixed refund is recorded once with both original tender amounts as the pilot rule. This records the refund in Supson; it does not move money in a bank account. This suite does **not** simulate physical device output or prove push or offline synchronization.

Set `SUPSON_PILOT_V2_BROWSER=1` for the optional Chromium smoke in `scripts/pilot-v2-browser.mjs`. Use installed Playwright/Chromium or the `SUPSON_PLAYWRIGHT_MODULE` and `SUPSON_CHROMIUM_BIN` paths. In a third disposable branch it uses the 390 px Manager interface to split two portions into two bills, settle one with ₭50,000 cash and ₭65,000 simulated transfer, settle the second with ₭115,000 cash, then check the receipt contents and record and report the daily close. This checks browser UI, not actual phone notifications, bank transfers or paper output.
