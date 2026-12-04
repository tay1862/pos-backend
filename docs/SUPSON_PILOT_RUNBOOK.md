# Supson POS: Kanghan Valley pilot

This build is for a supervised pilot, not approved for processing live sales.
Do not connect a production database to the pilot build. Keep Loyverse available.

## Start the web POS

Run from the source root. For a disposable development database use Bun and
`docker compose up -d postgres`, copy `.env.example` to `.env`, set separate
runtime and migration credentials, run `bun run db:migrate`, then
`bun run start`. Set `APP_ORIGIN` to the exact browser origin. The API remains
at `/api/v1`; the app is at `/pos/`. For a VPS or an in-store installation,
use a valid HTTPS origin for both, keep PostgreSQL private, and review
[deployment](DEPLOYMENT.md). A browser demo, where available, does not save
production records or verify an API.

For iPhone/iPad open the HTTPS app in Safari and add it to the Home Screen.
The same interface runs in Android Chrome and on desktop. The cashier Android
phone is the only device that should have the printer bridge installed for this pilot.
Use one named account per employee. Limit checkout, refund and reprint permissions
separately. Keep the KDS station view signed in using a kitchen account, not an owner.
For a waiter who also records serving, grant both `kitchen.view` and
`kitchen.serve` (not `kitchen.update`). Grant `payments.create` and
`tickets.close` only to the cashier role used by the pilot.
On a new staging server, the platform administrator uses the documented
`/api/v1/platform/bootstrap-admin` and `/api/v1/platform/organizations` endpoints
to bootstrap once and create the restaurant. The staging HTTPS application
expects a deployment-specific `bootstrapToken` for initial admin setup.
Keep the returned owner activation
link private and give it only to the intended owner. Set `INVITATION_BASE_URL`
to the same HTTPS host at `/pos/`. The owner accepts in the web app, signs in,
opens Staff, selects or creates the branch and role, then creates a staff
invitation. Send the generated link privately only to that employee. Existing
accounts accept by signing in; an invitation cannot reset their password.
Expired, revoked, or unused pre-upgrade invitations should be reissued rather
than converted by hand. For a lost unaccepted owner link, the platform admin
can reissue it with `POST /api/v1/platform/organizations/:id/owner-invitations`;
this does not replace an active owner. No invitation email is sent by Supson.

In the same owner Staff workspace, set up a LAK menu category and dishes, then
add an active kitchen station for the branch. Test one manually named order
from a waiter phone and verify it appears at the selected station. Pilot menu
entry supports a simple price per dish, not a full inventory or tax workflow.

Disposable PostgreSQL tests cover first-owner/staff onboarding and restricted
roles, but verify the same flow on the chosen staging HTTPS host before sharing
real staff links. Never use synthetic test accounts as production credentials.

## Printer acceptance matrix

Status words: **software checked** means only byte encoding, UI/build, or simulated
send was checked; **physical pass** requires a dated paper sample and user sign-off.
No Bluetooth write or Android share result proves the printer actually printed or cut.

| Route | Pilot strategy | Hardware status |
|---|---|---|
| DPDA M804 80 mm Bluetooth | Pair in Android settings. Use native Supson Print, select the conservative 80 mm profile, print sample with cutting off first. Enable partial cut only after verifying the printer has an automatic cutter. | Awaiting restaurant sample |
| Generic 58 mm Bluetooth Classic ESC/POS | Small-width raster with feed; no auto-cut assumption. | Awaiting each model |
| Generic 80 mm Bluetooth Classic ESC/POS | Use known printhead width (512 or 576 dots if applicable); opt in to cut for confirmed cutter models only. | Awaiting each model |
| Bluetooth LE only, USB, Ethernet, Wi-Fi, vendor SDK | Separate adapters/qualification. Not interchangeable with the Bluetooth Classic pilot. The M804 USB port is not the pilot's print path. | Not qualified |

Print one synthetic receipt containing Lao combining marks, price in LAK, a long
product name, a modifier and a total. Inspect centering, no blank bands and no clipped
text. Then test feed and one partial cut, three consecutive receipts, reconnect,
out of paper, power off during transfer, and intentional reprint. On uncertain
delivery, check the paper before resending; never initiate a second payment to reprint.
Record exact model, firmware or self-test page, Android version, transport, paper
width, width in dots, cut mode, APK version, date, results and photo.

## Release gate and tracker

Track owner, commit, environment/device, status, evidence, defect and retest for
each row. A software pass is not a physical or production operating pass.

| ID | Gate | Expected evidence |
|---|---|---|
| P01 | One waiter names an Open Ticket, adds an order later and renames the same Ticket | Two devices show the same ID and updated label, with no duplicate dispatch or lost kitchen progress |
| P02 | Kitchen handles each portion | Start/ready for one of two portions; new active work is visible after completed history |
| P03 | Cashier-only money and retry controls | Waiter blocked, cashier authorized, retry not charged twice, totals and audit rows match |
| P04 | Install and usability | Actual iPhone/Android, iPad and desktop; screenshots and one-handed waiter flow |
| P05 | Physical printing | Model matrix above, signed receipt samples |
| P06 | Restore and reconcile | Restore backup off-host and compare ticket count and tender totals; record time |
| P07 | Owner onboarding and supervised service | New staff activation verified; owner approves pilot window and Loyverse fallback |

Run the internal checks with `bun run typecheck`, `bun test`, and
`bun run build`; see [fresh-database pilot testing](../scripts/pilot-testing.md)
for the HTTP test with disposable PostgreSQL. Re-run on each candidate. Default
to no offline financial writes; a reconnect must not repeat a payment. Use a
separate demo dataset and synthetic cash until the release gates are signed off.

The optional backup drill creates a second separate PostgreSQL cluster and
reconciles synthetic tickets, bills, cash/refund totals and audit events before
checking restored cashier login. Run it before a pilot, then repeat on a
staging backup with your storage/retention policy. A disposable-cluster timing
is not a production recovery objective.

For the browser-only demo smoke, install Playwright in a separate tool workspace
and use `PLAYWRIGHT_MODULE` to point to it. With the app running at a loopback
origin, run `SUPSON_SMOKE_ORIGIN=http://127.0.0.1:3000 node scripts/check-pwa.mjs`.
Use `CHROMIUM_EXECUTABLE` only to override Playwright's installed browser.
This exercises three viewport widths from 390 to 1440 px in Chromium and checks
that demo mode never writes to the API or shares a receipt; it does not replace
Safari, Add to Home Screen, Android Share, or physical printer testing.

General ESC/POS cutter reference: [Epson GS V](https://download4.epson.biz/sec_pubs/pos/reference_en/escpos/gs_cv.html).
This is not proof of the exact DPDA firmware. The
[M804 family specification](https://www.kmingpos.com/High-Speed-Printer-80mm-Bill-Thermal-Receipt-Printer-Machine-Wifi-BT-Pos-Terminal-Receipt-Printer-PG)
lists optional interfaces; validate the label and the specific machine.
