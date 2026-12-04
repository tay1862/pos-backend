# Supson POS · Pilot evidence

## Verified in a disposable environment

| Area | Verified result | Repeatable evidence |
|---|---|---|
| Checkout and kitchen controls | Lao ticket label and rename, station dispatch, separate portion states, waiter/cashier permissions, duplicate dispatch and payment protection, close and audit | [HTTP integration test](../tests/pilot-flow.integration.test.ts) |
| Browser against PostgreSQL | Separate phone-width waiter, tablet-width kitchen and desktop cashier sessions; synthetic cash receipt preview and close | [Browser test](../scripts/pilot-browser.mjs) |
| Account onboarding | Fresh owner/staff invitations, existing identity proof without resetting its password, wrong address and revoked/used link rejection, role scope, audit, deactivation | [Invitation integration test](../tests/onboarding.integration.test.ts) |
| Owner menu setup | Chromium + disposable PostgreSQL: owner created Lao dish and LAK price, waiter saw the matching menu item, and dispatched it to the newly configured kitchen station. | Owner workspace on `/pos/` |
| PWA shell | Chromium at 390, 820 and 1440 px; demo does not write to the API or share receipts | [PWA smoke](../scripts/check-pwa.mjs) |
| Backup/restore | Separate PostgreSQL 16.16 clusters: 2 tickets, 2 bills, 2 cash payments, ₭140,000 in simulated cash and 46 matching audit rows. Restored cashier API and restricted database role passed. | [Backup drill](../scripts/pilot-testing.md#isolated-backup-and-restore-drill) |
| Printer software | Signed pilot APK; 59 automated receipt encoding and profile checks. Test includes 58 mm/384-dot and 80 mm/512- and 576-dot profiles; no paper was printed in this environment. | [Native Android print](../android-print/README.md) |

## Hold before going live

1. Deploy only to a separate HTTPS staging server. Verify clean install, configuration, bank/cash policy, backup storage, and restoration on the actual infrastructure.
2. On physical devices, sign in and install or add the PWA on iPhone, iPad and Android; verify count and role views.
3. Pair and print on the exact DPDA M804 with the designated Android cashier. Verify Lao, LAK, feed and optional partial cut with the real paper evidence.
4. Run one supervised shift with an agreed rollback to Loyverse. Do not claim printer coverage, operating effectiveness or production recovery targets from the automated suite.
