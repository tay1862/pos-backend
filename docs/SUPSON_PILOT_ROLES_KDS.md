# Supson Pilot: staff duties and kitchen routing

A staff member has one account and can hold more than one role. Owner is established
by the organization membership, not by a custom role name. Owner manages staff and
assignments. Manager replaces the separate Cashier role with branch checkout/refund
and operations permissions; a Manager is not a Kitchen or Waiter unless Owner also
assigns those duties. Waiters share open tickets at assigned locations. Kitchen staff
can read their branch's station queues, but only act on explicitly assigned stations.
A Waiter can mark READY portions as SERVED independently of kitchen assignments.

## Upgrade checklist

1. Before migration, list each location's existing Cashier account assignments.
2. After migration, Owner reviews those users individually before assigning Manager
   (which adds price, discount and refund powers). No legacy Cashier is promoted
   automatically. Existing explicitly named Manager duties are normalized.
3. Owner assigns a personal account its branch, role(s) and station(s). Configure
   branch category routes before the first order. No route or station assignment is
   guessed during migration.
4. Confirm one authorized Android still prints receipts. A station operator can no
   longer claim or reprint the branch's general print queue.

## API

- `PATCH /employees/:id/assignments`: Owner only; replace provided `roleIds` and/or
  `locationIds` arrays. Removing a location removes its station assignments.
- `PUT /employees/:id/kitchen-stations`: Owner only; replaces all `stationIds`.
  Only active stations in an assigned branch are eligible. Granting a station ID
  alone does not grant the Kitchen update permission.
- `GET /kitchen-routing?locationId=…`, `PUT /kitchen-routing`: Manager/Owner.
  PUT accepts `{locationId, categoryId, stationId}`; null station removes the route.
- `POST /orders/:id/kitchen-dispatches`: require an idempotency key; body `{}` sends
  all unsent items. Optional quantities can select part of the order. Every group
  created by one request uses the same `dispatchNumber`. A missing/inactive route
  aborts the entire automatic send. Only when a category lacks a destination may
  the legacy explicit station field supply the fallback. Existing assigned routes
  still take priority. Ticket label changes do not dispatch food again.
- `GET /kitchen-jobs`: jobs expose `canUpdate` and `canServe`; items expose the
  order-time notes and modifiers. Optional station/location filters do not grant
  mutation authority. A just-cancelled item remains visible briefly.
- `POST /kitchen-job-items/:id/transitions`: station-scoped Kitchen preparation;
  partial quantity produces a new independent item. Waiter serves READY items.
  Cancellation acts on the sales order item through the separate confirmed
  Manager/Owner operation, not the kitchen transition endpoint.

## One designated receipt-printing account

Owner selects one active Manager per branch using
`PUT /locations/:id/receipt-printer` with `{ employeeId }`, or sends null to clear.
`GET` exposes `canPrint` to a scoped Manager and the selected employee ID only
to Owner. Changing branches, removing the Manager duty, or deactivating a user
revokes their designation; there is no automatic replacement. Attach Supson Print
to one physical Android and pair it at the restaurant. The app gates its managed
handoff and the server's receipt queue by account. This does not remotely control
Android sharing, pre-existing exported copies, or the printer hardware.
