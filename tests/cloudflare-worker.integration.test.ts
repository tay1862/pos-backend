import { expect, test } from "bun:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import worker from "../src/worker";

const dbUrl = process.env.SUPSON_WORKER_TEST_DATABASE_URL;
if (!dbUrl) test.skip("Workers backend integration requires disposable loopback PostgreSQL", () => {});
else {
  const db = new URL(dbUrl);
  if (db.hostname !== "127.0.0.1" || !/^\/supson_pilot_\d+$/.test(db.pathname)) throw new Error("Disposable loopback DB required");
  test("Worker: signed Access onboarding, cookie/identity separation and synthetic mixed checkout", async () => {
    const issuer = "https://supson-integration-fixture.cloudflareaccess.com";
    const aud = "b".repeat(64);
    const origin = "https://supson-pos-staging.fixture.workers.dev";
    const owner = "worker-owner@example.test";
    const other = "worker-other@example.test";
    const bootstrap = "synthetic-worker-bootstrap-for-local-testing-only";
    const pair = await generateKeyPair("RS256", { extractable: true });
    const jwk = { ...await exportJWK(pair.publicKey), kid: "worker-test-key" };
    const sign = (email: string) => new SignJWT({ email }).setProtectedHeader({ alg: "RS256", kid: jwk.kid })
      .setIssuer(issuer).setAudience(aud).setSubject(email).setIssuedAt().setExpirationTime("3m").sign(pair.privateKey);
    const ownerJwt = await sign(owner), otherJwt = await sign(other);
    const previousFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0]) => {
      if (String(input instanceof Request ? input.url : input) !== issuer + "/cdn-cgi/access/certs") throw new Error("No external network in test");
      return Response.json({ keys: [jwk] });
    }, { preconnect: previousFetch.preconnect });
    const env = {
      APP_ORIGIN: origin, ACCESS_TEAM_DOMAIN: issuer, ACCESS_AUD: aud,
      PLATFORM_ADMIN_EMAIL: owner, PLATFORM_BOOTSTRAP_TOKEN: bootstrap,
      HYPERDRIVE: { connectionString: dbUrl },
      ASSETS: { async fetch(request: Request) { return new Response("PWA:" + new URL(request.url).pathname); } }
    };
    let organization = "", cookie = "";
    const wait: Promise<unknown>[] = [];
    const ctx = { waitUntil(p: Promise<unknown>) { wait.push(p); } };
    async function req<T>(path: string, body?: object, { status = 200, method, jwt = ownerJwt, key, includeOrigin = true }: {
      status?: number; method?: string; jwt?: string; key?: string; includeOrigin?: boolean;
    } = {}) {
      const headers = new Headers();
      if (jwt) headers.set("Cf-Access-Jwt-Assertion", jwt);
      if (cookie) headers.set("Cookie", cookie);
      if (organization) headers.set("X-Organization-Id", organization);
      if (includeOrigin) headers.set("Origin", origin);
      if (body) headers.set("Content-Type", "application/json");
      if (key) headers.set("Idempotency-Key", key);
      const res = await worker.fetch(new Request(origin + "/api/v1" + path, { method: method ?? (body ? "POST" : "GET"),
        headers, body: body ? JSON.stringify(body) : undefined }), env, ctx);
      await Promise.all(wait.splice(0));
      const parsed = await res.json() as { data: T; error?: { code: string } };
      if (res.status !== status) throw new Error(`Worker ${path}: ${res.status}, wanted ${status}, ${parsed.error?.code ?? ""}`);
      return { data: parsed.data, error: parsed.error, setCookie: res.headers.get("Set-Cookie") };
    }
    const create = async <T = {id:string}>(path: string, body: object, key?: string) => (await req<T>(path, body, { status: 201, ...(key ? { key } : {}) })).data;
    try {
      const shell = await worker.fetch(new Request(origin+"/pos/",{headers:{"Cf-Access-Jwt-Assertion":ownerJwt}}),env,ctx);
      expect(await shell.text()).toBe("PWA:/index.html");
      expect((await req("/ready")).data).toMatchObject({ status: "ready" });
      expect((await req("/auth/mode")).data).toEqual({ mode: "CLOUDFLARE_ACCESS", email: owner, mayBootstrap: true });
      await req("/platform/bootstrap-admin", { email: owner, name: "Test Owner", bootstrapToken: bootstrap }, { status: 403, jwt: otherJwt });
      await req("/platform/bootstrap-admin", { email: owner, name: "Test Owner", bootstrapToken: bootstrap }, { status: 403, includeOrigin: false });
      await create("/platform/bootstrap-admin", { email: owner, name: "Test Owner", bootstrapToken: bootstrap });
      const logged = await req("/auth/login", {});
      expect(logged.setCookie).toContain("Secure");
      cookie = logged.setCookie!.split(";")[0]!;
      await req("/auth/session", undefined, { jwt: otherJwt, status: 401 });
      await req("/auth/session", undefined, { jwt: "", status: 403 });
      const org = await create<{organization:{id:string};ownerInvitation:{url:string}}>("/platform/organizations", {
        name:"Worker Test Shop", slug:"worker-staging-fixture", ownerName:"Test Owner", ownerEmail:owner
      });
      organization = org.organization.id;
      const token = new URLSearchParams(new URL(org.ownerInvitation.url).hash.slice(1)).get("token")!;
      await req("/auth/accept-invitation", {token,email:owner}, {status:404,jwt:otherJwt});
      expect((await req("/auth/accept-invitation", {token,email:owner})).data).toMatchObject({accepted:true});
      const location = await create("/locations",{name:"Test branch",code:"test"});
      const unit = await create("/catalog/units",{name:"ຈານ",code:"dish",symbol:"ຈານ"});
      const product = await create("/catalog/products",{name:"ອາຫານທົດລອງ",type:"PREPARED"});
      const variant = await create("/catalog/variants",{productId:product.id,unitId:unit.id,name:"ຈານ"});
      const prices = await create("/catalog/price-lists",{name:"ລາຄາທົດລອງ",currency:"LAK",default:true});
      await create("/catalog/price-list-items",{priceListId:prices.id,variantId:variant.id,price:"35000"});
      const draft = await create<{ticket:{id:string};order:{id:string}}>("/tickets",{locationId:location.id,context:"TAKEAWAY",label:"ເລກ 01"});
      const item = await create(`/orders/${draft.order.id}/items`,{variantId:variant.id,quantity:"1"});
      const bill = await create<{id:string;total:string}>(`/orders/${draft.order.id}/bills`,{items:[{orderItemId:item.id,quantity:"1"}]},"bill-1");
      await req(`/bills/${bill.id}/issue`,undefined,{method:"POST"});
      const payload={tenders:[{method:"CASH",amount:"10000"},{method:"TRANSFER",amount:"25000"}],transferConfirmed:true};
      expect((await req(`/bills/${bill.id}/payments`,payload,{status:409,key:"pay-1"})).error?.code).toBe("vat_pending");
      const vat = await req<{businessDate:string}>("/catalog/vat-settings");
      await create("/catalog/vat-settings",{mode:"NOT_REGISTERED",effectiveDate:vat.data.businessDate});
      const paid = await create<{receipt:{total:string;tenders:unknown[]}}>(`/bills/${bill.id}/payments`,payload,"pay-1");
      expect(paid.receipt.total).toBe("35000.000000");
      expect(paid.receipt.tenders).toHaveLength(2);
    } finally { globalThis.fetch = previousFetch; await Promise.all(wait); }
  }, 35_000);
}
