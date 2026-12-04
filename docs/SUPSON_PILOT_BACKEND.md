# Supson pilot backend contract

Pilot only; project remains Ticket-first. No table or floor entities are added.

## Tickets and settlement

- Authenticated POS staff can read `GET /api/v1/organization` (including effective `data.permissions`) and their assigned locations from `GET /api/v1/locations`. `GET /api/v1/tickets` can filter by status and location. These are read-only capabilities, not administration access.
- First save for `DINE_IN` requires a trimmed nonblank `label` (maximum 120 characters). Other sales types can omit it. The label is not a unique key; use the immutable Ticket ID for every follow-on action. `PATCH /api/v1/tickets/:id` requires the latest version. Renaming does not dispatch food or reset its status.
- `POST /api/v1/tickets` and `POST /api/v1/orders/:id/items` accept an optional `Idempotency-Key`. The pilot front end should supply stable keys, one per intended write. Reusing a key with the matching data replays the saved response; do not generate a new key when the outcome is unknown.
- Recording a payment, creating its draft bill, and issuing that bill now require the `payments.create` grant instead of `tickets.update`. Explicitly grant cashiers this permission and add `tickets.close` for those closing tills. Grants are not applied automatically to pre-existing roles. Keep waiter and cashier permissions distinct. Only grant `refunds.create` to the appropriate refund approvers.
- Bill/payment/refund idempotency keys are scoped to the organization, the user, and the operation. Checkout in two concurrent tabs must not record more than the outstanding amount. A Ticket cannot close while it has draft bills, unpaid issued bills, unbilled items or active kitchen work.

## Kitchen

- `GET /api/v1/kitchen-jobs` requires `kitchen.view` or `kitchen.update`. Optional filters: `locationId`, `stationId`, `cursor`. Read `data.nextCursor` and page while non-null to include all active tickets. Bounds: 100 active jobs per page and all their items. Fully terminal jobs are not returned; terminal portions of a job still in progress are included. Results are always organization/location scoped. Job rows include current `ticketLabel`, `ticketNumber`, and `stationName`; item rows also include `name` and `productName`.
- `POST /api/v1/kitchen-job-items/:id/transitions` takes `{status, version, quantity?}`. Without `quantity`, move the entire row to its next allowed status. Pass a positive decimal string, e.g. `"1"`, to move one portion. A partial move returns the moved row as `data` (new ID), with the original status/remaining quantity and bumped version in `remainder`. Re-read the queue after transitions and conflicts. Kitchen staff use `kitchen.update`; staff serving completed portions may use `kitchen.serve` without the authority to prepare/cancel dishes.
- User-facing printing is a separate Android workflow. Accepting a share intent or a successful Bluetooth write is not evidence that paper printed.

## Pilot limits

- Keep deferred/offline mutation replay outside the pilot until its separate authorization and validation paths are verified. A loss of connection must not silently turn a write into a success.
- Invitations created before migration 0016 have no binding to a pending employee. They cannot be used to claim an account or grant new access; a legacy account whose initial password was never known needs administrator-led recovery, not a login bypass.
- Production still needs a controlled delivery channel for one-time links, OAuth/browser session practices appropriate to the deployment, encrypted transport, device-based receipt tests, and real off-host recovery and shift reconciliation.


## Owner and staff onboarding

1. Bootstrap the configured platform admin in a fresh installation and sign in. Production requires a random `PLATFORM_BOOTSTRAP_TOKEN` (at least 32 characters); present it as the JSON `bootstrapToken` field only to the bootstrap route. Do not paste it in a URL or activity log. The platform admin calls `POST /api/v1/platform/organizations`, which returns a one-use URL and leaves the owner profile inactive and unlinked. If the unaccepted URL is lost, `POST /api/v1/platform/organizations/:id/owner-invitations` replaces it for the **same** intended account and invalidates the old URL.
2. Share the returned link privately with the verified recipient. The server does not send email. The token is stored hashed, has a seven-day expiry, and travels in the application's URL fragment, not in the request URI. The application submits it with the invited email to `POST /api/v1/auth/accept-invitation`. An existing account has to sign in as itself and keeps its credentials; a new account supplies a name and a password and signs in after acceptance.
3. The organization owner creates staff roles and active locations, then calls `POST /api/v1/staff-invitations` with `{email, displayName, roleIds, locationIds}` and the organization header. Do not grant the Owner role to staff. The accepted account receives only that organization's specified staff and location assignments. This is recorded in the audit trail without tokens or passwords.
4. `GET /api/v1/staff-invitations` lists statuses, not links. Use `DELETE /api/v1/staff-invitations/:id` for unspent links. For an accepted employee, the owner calls `POST /api/v1/employees/:id/deactivate` with a reason to suspend this organization's access. Other organizations and the user's password are unaffected.
