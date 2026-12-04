const organizationParameter = { $ref: "#/components/parameters/OrganizationHeader" };
const idempotencyParameter = { $ref: "#/components/parameters/IdempotencyKey" };
function pilotOperation(summary: string, code: string, description: string, pathIds: string[] = [], keyed = false) {
  return {
    summary, description,
    parameters: [
      organizationParameter,
      ...pathIds.map((name) => ({ name, in: "path", required: true, schema: { type: "string", format: "uuid" } })),
      ...(keyed ? [idempotencyParameter] : [])
    ],
    responses: { [code]: { description: "Success" }, "403": { description: "Not authorized for this action or branch" },
      "409": { description: "State or concurrency conflict" } }
  };
}

export function openApiDocument() {
  return {
    openapi: "3.1.0",
    info: {
      title: "Ticket-first POS Backend API",
      version: "0.2.0-pilot",
      description: "Implemented foundation and Ticket-first sales, restaurant, inventory, wholesale and sync APIs. Supson pilot uses the online Ticket, checkout and kitchen flows."
    },
    servers: [{ url: "/api/v1" }],
    security: [{ cookieSession: [] }, { bearerSession: [] }],
    components: {
      securitySchemes: {
        cookieSession: { type: "apiKey", in: "cookie", name: "pos_session" },
        bearerSession: { type: "http", scheme: "bearer" }
      },
      parameters: {
        OrganizationHeader: {
          name: "X-Organization-Id",
          in: "header",
          required: true,
          schema: { type: "string", format: "uuid" },
          description: "Organization selected for this request; membership is checked server-side."
        },
        IdempotencyKey: {
          name: "Idempotency-Key",
          in: "header",
          required: true,
          schema: { type: "string" },
          description: "Required for financial and kitchen dispatch writes. Reuse with the same payload to replay safely."
        },
        OptionalIdempotencyKey: {
          name: "Idempotency-Key",
          in: "header",
          required: false,
          schema: { type: "string" },
          description: "Recommended: one stable key per intended write. Reuse only for retrying the same payload."
        },
        LocationFilter: {
          name: "locationId",
          in: "query",
          required: false,
          schema: { type: "string", format: "uuid" }
        }
      },
      schemas: {
        Error: {
          type: "object",
          required: ["error", "requestId"],
          properties: {
            error: {
              type: "object",
              required: ["code", "message"],
              properties: {
                code: { type: "string" },
                message: { type: "string" },
                details: {}
              }
            },
            requestId: { type: "string" }
          }
        }
      },
      "x-tenant-isolation": "All tenant routes require X-Organization-Id and evaluate membership, permission, and location assignment inside a transaction-scoped RLS context.",
      "x-concurrency": "Mutable records use version checks; financial, inventory, and kitchen aggregate writes use idempotency keys and transaction locks."
    },
    paths: {
      "/employees/{id}/assignments": { patch: pilotOperation("Replace employee assignments", "200", "Owner only. Assign multiple roles and allowed branches.", ["id"]) },
      "/employees/{id}/kitchen-stations": { put: pilotOperation("Set writable kitchen stations for an employee", "200", "Owner only. Assigned stations must belong to the employee's branches.", ["id"]) },
      "/kitchen-routing": {
        get: pilotOperation("List category routes", "200", "Provide locationId as a query parameter."),
        put: pilotOperation("Set a category route", "200", "Body: locationId, categoryId and stationId, or null to remove.")
      },
      "/catalog/vat-settings": {
        get: pilotOperation("Read VAT settings", "200", "An unconfigured policy remains PENDING."),
        post: pilotOperation("Add effective-dated VAT settings", "201", "Owner only; affects future applicable prices, not posted receipts.")
      },
      "/catalog/stock-settings": {
        get: pilotOperation("Read stock configuration", "200", "Stock setting defaults to disabled."),
        patch: pilotOperation("Change stock configuration", "200", "Body: enabled boolean. No recipe automation.")
      },
      "/catalog/loyverse/preview": { post: pilotOperation("Preview a Loyverse Item List CSV", "200", "No products are changed; the caller receives a token for that exact CSV.") },
      "/catalog/loyverse/import": { post: pilotOperation("Import a previewed Item List CSV", "201", "Requires the same CSV and its unexpired preview token.") },
      "/orders/{id}/items/{itemId}/cancel": { post: pilotOperation("Cancel an unpaid order line", "200", "Manager or Owner; supply confirmed: true and a reason.", ["id", "itemId"], true) },
      "/orders/{id}/bills/split": { post: pilotOperation("Allocate an order to two bills", "201", "Supply first and second allocation lists. Does not resend any dish.", ["id"], true) },
      "/bills/{id}/receipt": { get: pilotOperation("Get immutable paid receipt", "200", "Reads server-side receipt snapshot.", ["id"]) },
      "/bills/{id}/refund": { post: pilotOperation("Record full-bill refund", "201", "Requires reason and confirmation. No bank movement is initiated by this API.", ["id"], true) },
      "/locations/{id}/receipt-printer": {
        get: pilotOperation("Check designated receipt printer access", "200", "One manager account may print per branch.", ["id"]),
        put: pilotOperation("Set designated Manager for receipts", "200", "Owner only. Use null to clear.", ["id"])
      },
      "/locations/{id}/receipts": { get: pilotOperation("List paid receipt records", "200", "Manager or Owner scoped to the branch.", ["id"]) },
      "/locations/{id}/cash-movements": { post: pilotOperation("Record opening float or cash movement", "201", "Records one opening float and reasoned cash deposits or withdrawals.", ["id"], true) },
      "/locations/{id}/day-close": {
        get: pilotOperation("Read daily reconciliation", "200", "Provide businessDate; cash and bank transfer remain separate.", ["id"]),
        post: pilotOperation("Confirm daily reconciliation", "201", "Once per branch and business date.", ["id"], true)
      },
      "/locations/{id}/day-close/corrections": { post: pilotOperation("Append a daily close correction", "201", "Manager or Owner; preserves the original amounts.", ["id"], true) },
      "/locations/{id}/reports": { get: pilotOperation("Read register report", "200", "Branch-scoped register summary.", ["id"]) },
      "/reports/operations": { get: pilotOperation("Read operations report", "200", "Provide locationId, from and to. Missing cost basis is not treated as zero.") },
      "/health": {
        get: {
          security: [],
          responses: {
            "200": { description: "Process is running" }
          }
        }
      },
      "/ready": {
        get: {
          security: [],
          responses: {
            "200": { description: "Database is reachable" },
            "503": { description: "Database is not reachable" }
          }
        }
      },
      "/platform/bootstrap-admin": {
        post: {
          security: [],
          summary: "Create the first platform admin when no users exist",
          description: "Requires the configured bootstrapToken when a token is configured. Production requires a bootstrap token.",
          requestBody: { required: true, content: { "application/json": { schema: {
            type: "object", required: ["email", "name", "password"],
            properties: {
              email: { type: "string", format: "email" },
              name: { type: "string" },
              password: { type: "string", minLength: 12, maxLength: 256, writeOnly: true },
              bootstrapToken: { type: "string", minLength: 32, maxLength: 256, writeOnly: true }
            }
          } } } },
          responses: {
            "201": { description: "Platform admin created" },
            "403": { description: "Bootstrap secret or email is not authorized" },
            "409": { description: "Bootstrap is locked" }
          }
        }
      },
      "/auth/login": { post: { security: [], summary: "Create a revocable session", responses: { "200": { description: "Logged in" } } } },
      "/auth/accept-invitation": {
        post: {
          security: [{}, { cookieSession: [] }, { bearerSession: [] }],
          summary: "Accept an email-bound, one-time owner or staff invitation",
          description: "An unregistered recipient sets a name and password, then signs in separately. An existing account must be signed in as the invited identity; its credentials are never changed by accepting an invitation.",
          requestBody: { required: true, content: { "application/json": { schema: {
            type: "object", required: ["token", "email"],
            properties: {
              token: { type: "string", minLength: 64, maxLength: 64 },
              email: { type: "string", format: "email" },
              name: { type: "string", minLength: 1, maxLength: 120 },
              password: { type: "string", minLength: 12, maxLength: 256, writeOnly: true }
            }
          } } } },
          responses: {
            "200": { description: "Invitation accepted; no new session is created" },
            "400": { description: "A new account needs a name and password" },
            "401": { description: "Sign in as the existing invited account" },
            "404": { description: "Invalid invitation token or email" },
            "409": { description: "Invitation was consumed, revoked, or its assigned identity/scope is no longer valid" },
            "410": { description: "Invitation expired" }
          }
        }
      },
      "/auth/logout": { post: { summary: "Revoke current session", responses: { "200": { description: "Logged out" } } } },
      "/auth/session": { get: { summary: "Read current session", responses: { "200": { description: "Current session" } } } },
      "/auth/sessions": { get: { summary: "List active sessions", responses: { "200": { description: "Active sessions" } } } },
      "/auth/sessions/{id}": { delete: { summary: "Revoke another session", responses: { "200": { description: "Revoked" } } } },
      "/me": { get: { summary: "Current user profile", responses: { "200": { description: "Profile" } } } },
      "/organizations": { get: { summary: "Current user's organizations", responses: { "200": { description: "Organizations" } } } },
      "/platform/organizations": { post: { summary: "Platform admin creates an organization and reserves an owner invitation", description: "No login or owner membership is created until the invited identity accepts. The URL carries the token in a fragment and is returned only at creation.", responses: { "201": { description: "Organization created" } } } },
      "/platform/organizations/{id}/owner-invitations": {
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        post: {
          summary: "Reissue a pending owner invitation for the same identity (platform admin only)",
          responses: { "201": { description: "Fresh one-use URL; earlier URL revoked" }, "403": { description: "Platform admin access required" }, "409": { description: "Owner was already activated or reservation is no longer valid" } }
        }
      },
      "/organization": {
        get: { summary: "Read selected organization and effective role grants", responses: { "200": { description: "Organization fields plus data.permissions (effective permission codes for the caller)" } } },
        patch: { summary: "Update selected organization with version check", responses: { "200": { description: "Organization updated" }, "409": { description: "Version conflict" } } }
      },
      "/locations": {
        get: { summary: "List accessible locations for selected organization", responses: { "200": { description: "All organization locations for owners, assigned locations only for staff" } } },
        post: { summary: "Create a location", responses: { "201": { description: "Location created" } } }
      },
      "/employees": {
        get: { summary: "List employees for selected organization", responses: { "200": { description: "Employees" } } },
        post: { summary: "Create employee", responses: { "201": { description: "Employee created" } } }
      },
      "/employees/{id}/deactivate": {
        parameters: [
          { $ref: "#/components/parameters/OrganizationHeader" },
          { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }
        ],
        post: {
          summary: "Deactivate staff access for this organization (owner only)",
          description: "The employee loses access to this organization without changing their password or other organizations.",
          requestBody: { required: true, content: { "application/json": { schema: {
            type: "object", required: ["reason"], properties: { reason: { type: "string", minLength: 1, maxLength: 240 } }
          } } } },
          responses: { "200": { description: "Employee access suspended" }, "403": { description: "Owner access required" }, "409": { description: "Organization owners are protected" } }
        }
      },
      "/staff-invitations": {
        parameters: [{ $ref: "#/components/parameters/OrganizationHeader" }],
        get: {
          summary: "List staff invitation status (owner only)",
          responses: { "200": { description: "Invitation metadata; never returns URLs or tokens" }, "403": { description: "Owner access required" } }
        },
        post: {
          summary: "Reserve a staff profile and create a one-use invite (owner only)",
          requestBody: { required: true, content: { "application/json": { schema: {
            type: "object", required: ["email", "displayName", "locationIds", "roleIds"],
            properties: {
              email: { type: "string", format: "email" },
              displayName: { type: "string", minLength: 1, maxLength: 120 },
              locationIds: { type: "array", minItems: 1, items: { type: "string", format: "uuid" } },
              roleIds: { type: "array", minItems: 1, items: { type: "string", format: "uuid" } }
            }
          } } } },
          responses: { "201": { description: "Invitation id, email, expiration and one-time share URL" }, "403": { description: "Owner access required" }, "409": { description: "Recipient already linked or has a pending invitation" } }
        }
      },
      "/staff-invitations/{id}": {
        parameters: [
          { $ref: "#/components/parameters/OrganizationHeader" },
          { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }
        ],
        delete: {
          summary: "Revoke an unaccepted staff invitation (owner only)",
          responses: { "200": { description: "Invitation revoked" }, "403": { description: "Owner access required" }, "404": { description: "No pending invitation in this organization" } }
        }
      },
      "/permissions": { get: { summary: "List permission codes", responses: { "200": { description: "Permissions" } } } },
      "/roles": {
        get: { summary: "List roles", responses: { "200": { description: "Roles" } } },
        post: { summary: "Create role", responses: { "201": { description: "Role created" } } }
      },
      "/audit-logs": { get: { summary: "List audit logs", responses: { "200": { description: "Audit logs" } } } },
      "/catalog/categories": {
        get: { summary: "List catalog categories", responses: { "200": { description: "Categories" } } },
        post: { summary: "Create catalog category", responses: { "201": { description: "Category created" } } }
      },
      "/catalog/categories/{id}": { patch: { summary: "Update catalog category with version check", responses: { "200": { description: "Category updated" }, "409": { description: "Version conflict" } } } },
      "/catalog/units": {
        get: { summary: "List sellable or inventory units", responses: { "200": { description: "Units" } } },
        post: { summary: "Create unit", responses: { "201": { description: "Unit created" } } }
      },
      "/catalog/units/{id}": { patch: { summary: "Update unit with version check", responses: { "200": { description: "Unit updated" }, "409": { description: "Version conflict" } } } },
      "/catalog/products": {
        get: { summary: "List products", responses: { "200": { description: "Products" } } },
        post: { summary: "Create product", responses: { "201": { description: "Product created" } } }
      },
      "/catalog/products/{id}": { patch: { summary: "Update product with version check", responses: { "200": { description: "Product updated" }, "409": { description: "Version conflict" } } } },
      "/catalog/variants": {
        get: { summary: "List product variants", responses: { "200": { description: "Variants" } } },
        post: { summary: "Create product variant", responses: { "201": { description: "Variant created" } } }
      },
      "/catalog/variants/{id}": { patch: { summary: "Update variant with version check", responses: { "200": { description: "Variant updated" }, "409": { description: "Version conflict" } } } },
      "/catalog/tax-rates": {
        get: { summary: "List tax rates", responses: { "200": { description: "Tax rates" } } },
        post: { summary: "Create tax rate", responses: { "201": { description: "Tax rate created" } } }
      },
      "/catalog/tax-rates/{id}": { patch: { summary: "Update tax rate with version check", responses: { "200": { description: "Tax rate updated" }, "409": { description: "Version conflict" } } } },
      "/catalog/price-lists": {
        get: { summary: "List price lists", responses: { "200": { description: "Price lists" } } },
        post: { summary: "Create price list", responses: { "201": { description: "Price list created" } } }
      },
      "/catalog/price-lists/{id}": { patch: { summary: "Update price list with version check", responses: { "200": { description: "Price list updated" }, "409": { description: "Version conflict" } } } },
      "/catalog/price-list-items": {
        get: { summary: "List prices", responses: { "200": { description: "Price list items" } } },
        post: { summary: "Create price", responses: { "201": { description: "Price created" } } }
      },
      "/catalog/price-list-items/{id}": { patch: { summary: "Update price with version check", responses: { "200": { description: "Price updated" }, "409": { description: "Version conflict" } } } },
      "/tickets": {
        get: {
          summary: "List tickets",
          parameters: [
            { $ref: "#/components/parameters/LocationFilter" },
            { name: "status", in: "query", schema: { type: "string", enum: ["OPEN", "CLOSED", "CANCELLED", "MERGED"] } }
          ],
          responses: { "200": { description: "Tickets" } }
        },
        post: {
          summary: "Create ticket and main order",
          description: "DINE_IN requires a nonblank label of up to 120 characters. The label is not the durable Ticket identifier.",
          parameters: [{ $ref: "#/components/parameters/OptionalIdempotencyKey" }],
          responses: { "201": { description: "Ticket created or same intent replayed" }, "409": { description: "Idempotency conflict" } }
        }
      },
      "/tickets/{id}": {
        get: { summary: "Get ticket detail", responses: { "200": { description: "Ticket detail" } } },
        patch: { summary: "Update open ticket with version check", responses: { "200": { description: "Ticket updated" }, "409": { description: "Version conflict" } } }
      },
      "/tickets/{id}/close": { post: { summary: "Close fully paid ticket", responses: { "200": { description: "Ticket closed" }, "409": { description: "Draft bill, outstanding amount, unbilled items, active kitchen work or version conflict" } } } },
      "/tickets/{id}/cancel": { post: { summary: "Cancel unpaid open ticket", responses: { "200": { description: "Ticket cancelled" }, "409": { description: "Ticket cannot be cancelled" } } } },
      "/orders/{id}/items": { post: {
        summary: "Add priced order item",
        parameters: [{ $ref: "#/components/parameters/OptionalIdempotencyKey" }],
        responses: { "201": { description: "Order item created or same intent replayed" }, "409": { description: "Idempotency conflict" } }
      } },
      "/orders/{id}/bills": { post: { summary: "Create bill from order item quantities", description: "Requires payments.create.", parameters: [{ $ref: "#/components/parameters/IdempotencyKey" }], responses: { "201": { description: "Bill created" }, "409": { description: "Quantity overallocated" } } } },
      "/bills/{id}/issue": { post: { summary: "Issue draft bill", description: "Requires payments.create.", responses: { "200": { description: "Bill issued" } } } },
      "/bills/{id}/void": { post: { summary: "Void unpaid bill", responses: { "200": { description: "Bill voided" }, "409": { description: "Bill has payments" } } } },
      "/bills/{id}/payments": { post: { summary: "Record manually confirmed payment", description: "Requires payments.create. Records funds verified outside the application; does not process a card or transfer.", parameters: [{ $ref: "#/components/parameters/IdempotencyKey" }], responses: { "201": { description: "Payment created" }, "409": { description: "Payment exceeds due" } } } },
      "/refunds": { post: { summary: "Create payment refund", responses: { "201": { description: "Refund created" }, "409": { description: "Refund exceeds payment" } } } }
      ,
      "/kitchen-stations": {
        get: { summary: "List kitchen stations", responses: { "200": { description: "Kitchen stations" } } },
        post: { summary: "Create kitchen station", responses: { "201": { description: "Kitchen station created" } } }
      },
      "/kitchen-stations/{id}": { patch: { summary: "Update kitchen station", responses: { "200": { description: "Kitchen station updated" } } } },
      "/orders/{id}/kitchen-dispatches": { post: { summary: "Dispatch remaining order items to kitchen and queue print job", responses: { "201": { description: "Kitchen dispatch created" } } } },
      "/kitchen-jobs": { get: {
        summary: "List active kitchen jobs and items for KDS polling",
        parameters: [
          { $ref: "#/components/parameters/LocationFilter" },
          { name: "stationId", in: "query", schema: { type: "string", format: "uuid" } },
          { name: "cursor", in: "query", schema: { type: "string", format: "uuid" }, description: "Previous response's data.nextCursor" }
        ],
        responses: { "200": { description: "data.jobs with current Ticket labels, data.items, and data.nextCursor (null at end)" } }
      } },
      "/kitchen-job-items/{id}/transitions": { post: {
        summary: "Move a whole kitchen item or a portion to its next status",
        requestBody: {
          required: true,
          content: { "application/json": { schema: {
            type: "object",
            required: ["status", "version"],
            properties: {
              status: { type: "string", enum: ["PREPARING", "READY", "SERVED"] },
              version: { type: "integer", minimum: 1 },
              quantity: { type: "string", description: "Optional positive decimal quantity; default moves the full source row." }
            }
          } } }
        },
        responses: { "200": { description: "Moved item as data and original remainder row (null for a full move)" }, "409": { description: "Version, status, or quantity conflict" } }
      } },
      "/print-jobs": { get: { summary: "List print jobs", responses: { "200": { description: "Print jobs" } } } },
      "/print-jobs/{id}/claim": { post: { summary: "Claim queued print job", responses: { "200": { description: "Print job claimed" } } } },
      "/print-jobs/{id}/ack": { post: { summary: "Acknowledge print job success or failure", responses: { "200": { description: "Print job acknowledged" } } } },
      "/print-jobs/{id}/reprint": { post: { summary: "Create marked copy print job with reason", responses: { "201": { description: "Reprint queued" } } } },
      "/warehouses": {
        get: { summary: "List warehouses", responses: { "200": { description: "Warehouses" } } },
        post: { summary: "Create warehouse", responses: { "201": { description: "Warehouse created" } } }
      },
      "/warehouses/{id}": { patch: { summary: "Update warehouse", responses: { "200": { description: "Warehouse updated" }, "409": { description: "Version conflict" } } } },
      "/inventory/on-hand": { get: { summary: "Read stock on hand from movement ledger", responses: { "200": { description: "Stock balances" } } } },
      "/inventory/adjustments": { post: { summary: "Create stock adjustment movement", responses: { "201": { description: "Stock movement created" } } } },
      "/inventory/counts": { post: { summary: "Create stock count draft", responses: { "201": { description: "Stock count created" } } } },
      "/inventory/counts/{id}/post": { post: { summary: "Post stock count and create ledger deltas", responses: { "200": { description: "Stock count posted" } } } },
      "/inventory/transfers": { post: { summary: "Create stock transfer draft", responses: { "201": { description: "Transfer created" } } } },
      "/inventory/transfers/{id}/post": { post: { summary: "Post stock transfer and create out/in movements", responses: { "200": { description: "Transfer posted" } } } },
      "/purchase-orders": { post: { summary: "Create purchase order", responses: { "201": { description: "Purchase order created" } } } },
      "/purchase-orders/{id}/order": { post: { summary: "Mark purchase order as ordered", responses: { "200": { description: "Purchase order ordered" } } } },
      "/purchase-orders/{id}/receipts": { post: { summary: "Receive purchase order items and add stock", responses: { "201": { description: "Purchase receipt created" } } } },
      "/recipes": {
        get: { summary: "List recipes", responses: { "200": { description: "Recipes" } } },
        post: { summary: "Create recipe/BOM", responses: { "201": { description: "Recipe created" } } }
      },
      "/customers": {
        get: { summary: "List wholesale customers", responses: { "200": { description: "Customers" } } },
        post: { summary: "Create wholesale customer", responses: { "201": { description: "Customer created" } } }
      },
      "/customers/{id}": { patch: { summary: "Update wholesale customer", responses: { "200": { description: "Customer updated" }, "409": { description: "Version conflict" } } } },
      "/customers/{id}/price-lists": { post: { summary: "Assign customer-specific price list", responses: { "200": { description: "Assignment saved" } } } },
      "/quotations": {
        get: { summary: "List quotations", responses: { "200": { description: "Quotations" } } },
        post: { summary: "Create quotation", responses: { "201": { description: "Quotation created" } } }
      },
      "/quotations/{id}/send": { post: { summary: "Send draft quotation", responses: { "200": { description: "Quotation sent" }, "409": { description: "Version conflict" } } } },
      "/quotations/{id}/accept": { post: { summary: "Accept sent quotation", responses: { "200": { description: "Quotation accepted" }, "409": { description: "Version conflict" } } } },
      "/quotations/{id}/cancel": { post: { summary: "Cancel quotation", responses: { "200": { description: "Quotation cancelled" } } } },
      "/invoices": {
        get: { summary: "List wholesale invoices", responses: { "200": { description: "Invoices" } } },
        post: { summary: "Create wholesale invoice", responses: { "201": { description: "Invoice created" } } }
      },
      "/invoices/{id}/issue": { post: { summary: "Issue draft invoice", responses: { "200": { description: "Invoice issued" }, "409": { description: "Version conflict" } } } },
      "/invoices/{id}/void": { post: { summary: "Void unpaid invoice", responses: { "200": { description: "Invoice voided" }, "409": { description: "Invoice has payments" } } } },
      "/invoices/{id}/payments": { post: { summary: "Record receivable payment", responses: { "201": { description: "Receivable payment created" }, "409": { description: "Payment exceeds balance" } } } },
      "/receivables": { get: { summary: "List invoice receivable balances", responses: { "200": { description: "Receivable balances" } } } },
      "/sync/events": { get: { summary: "Poll tenant sync events after a cursor", responses: { "200": { description: "Sync events with next cursor" } } } },
      "/sync/events/stream": { get: { summary: "Stream tenant sync events with Server-Sent Events", responses: { "200": { description: "SSE stream" } } } },
      "/sync/snapshot": { get: { summary: "Get latest tenant sync snapshot", responses: { "200": { description: "Latest sync snapshot or null" } } } },
      "/sync/snapshots/build": { post: { summary: "Build a tenant sync snapshot at the latest event sequence", responses: { "201": { description: "Snapshot built" } } } },
      "/sync/commands/process": { post: { summary: "Process received sync commands for supported command types", responses: { "200": { description: "Processing results" } } } },
      "/sync/presence": { get: { summary: "List device presence based on last sync activity", responses: { "200": { description: "Device presence" } } } },
      "/devices": {
        get: { summary: "List registered devices", responses: { "200": { description: "Devices" } } },
        post: { summary: "Register device identity", responses: { "201": { description: "Device registered" } } }
      },
      "/devices/{id}": { patch: { summary: "Update active device", responses: { "200": { description: "Device updated" }, "409": { description: "Version conflict" } } } },
      "/devices/{id}/revoke": { post: { summary: "Revoke active device", responses: { "200": { description: "Device revoked" }, "409": { description: "Version conflict" } } } },
      "/devices/{id}/sync-cursor": { post: { summary: "Checkpoint a device sync cursor", responses: { "200": { description: "Cursor stored" }, "404": { description: "Device not active" } } } },
      "/devices/{id}/sync-commands": {
        get: { summary: "List queued sync commands for a device", responses: { "200": { description: "Sync commands" } } },
        post: { summary: "Submit offline command batch for later conflict processing", responses: { "202": { description: "Commands received" }, "404": { description: "Device not active" } } }
      }
    },
    "x-future-ticket-contract": {
      phase: "3-4",
      endpoints: [
        "POST /tickets/{id}/merge"
      ],
      note: "No table management API, schema, permission, or workflow is part of this system."
    }
  };
}
