import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { openLedger, DAY_MS } from "../src/ledger.js";
import {
  CRYPTO_PACKAGE_LIST,
  PACKAGES,
  getCryptoPackage,
  getPackage,
  planRefund,
} from "../src/payments.js";
import {
  DEFAULT_USD_PRICES,
  applyNowPaymentsUpdate,
  createCryptoInvoice,
  createIpnServer,
  cryptoPrice,
  formatUsd,
  loadNowPaymentsConfig,
  reconcileCryptoOrder,
  reconcilePendingCryptoOrders,
  signIpnPayload,
  sortKeysDeep,
  verifyIpnSignature,
} from "../src/nowpayments.js";
import { formatStats, formatStoreMenu, storeKeyboard } from "../src/format.js";

function tempDb() {
  const dir = mkdtempSync(join(tmpdir(), "coswaifus-nowpayments-"));
  const ledger = openLedger({ path: join(dir, "nested", "payments.db") });
  return {
    ledger,
    dir,
    cleanup() {
      ledger.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function testConfig(overrides = {}) {
  return {
    apiKey: "test-api-key",
    ipnSecret: "test-ipn-secret",
    apiBase: "https://np.example.test/v1",
    ipnUrl: "https://bot.example.test/nowpayments/ipn",
    ipnPort: 5288,
    ipnPath: "/nowpayments/ipn",
    prices: { ...DEFAULT_USD_PRICES },
    successUrl: "https://example.test",
    cancelUrl: "https://example.test",
    enabled: true,
    ...overrides,
  };
}

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => body,
  };
}

test("NOWPayments config parses env, defaults and custom prices", () => {
  const config = loadNowPaymentsConfig({
    NOWPAYMENTS_API_KEY: " key ",
    NOWPAYMENTS_IPN_SECRET: " secret ",
    NOWPAYMENTS_API_BASE: "https://api-sandbox.nowpayments.io/v1/",
    NOWPAYMENTS_IPN_URL: "https://bot.example.test/ipn",
    NOWPAYMENTS_IPN_PORT: "6001",
    NOWPAYMENTS_IPN_PATH: "hooks/np",
    NOWPAYMENTS_PRICE_PREMIUM_30: "6.50",
    NOWPAYMENTS_PRICE_PREMIUM_60: "bad",
    COSWAIFUS_PUBLIC_URL: "https://coswaifus.example/",
  });
  assert.equal(config.enabled, true);
  assert.equal(config.apiKey, "key");
  assert.equal(config.ipnSecret, "secret");
  assert.equal(config.apiBase, "https://api-sandbox.nowpayments.io/v1");
  assert.equal(config.ipnPort, 6001);
  assert.equal(config.ipnPath, "/hooks/np");
  assert.equal(config.ipnUrl, "https://bot.example.test/ipn");
  assert.equal(config.prices.premium_30, 6.5);
  assert.equal(config.prices.premium_60, DEFAULT_USD_PRICES.premium_60);
  assert.equal(config.successUrl, "https://coswaifus.example");
  assert.equal(config.cancelUrl, "https://coswaifus.example");

  const defaults = loadNowPaymentsConfig({});
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.apiBase, "https://api.nowpayments.io/v1");
  assert.equal(defaults.ipnPort, 5288);
  assert.equal(defaults.ipnPath, "/nowpayments/ipn");
  assert.deepEqual(defaults.prices, { premium_30: 5, premium_60: 9 });
  assert.equal(cryptoPrice(defaults, "premium_30"), 5);
  assert.equal(cryptoPrice(defaults, "premium_60"), 9);
  assert.equal(formatUsd(5), "5.00");
  assert.equal(getCryptoPackage("premium_30").days, 30);
  assert.equal(getCryptoPackage("premium_60").days, 60);
  assert.equal(getCryptoPackage("supporter"), null);
  assert.equal(getCryptoPackage("premium_90"), null);
  assert.equal(getPackage("premium_60").days, 60);
});

test("crypto checkout is disabled gracefully without an API key", async () => {
  const { ledger, cleanup } = tempDb();
  try {
    let called = false;
    const result = await createCryptoInvoice({
      ledger,
      userId: 42,
      chatId: 42,
      packageId: "premium_30",
      config: testConfig({ apiKey: "", enabled: false }),
      fetchImpl: async () => {
        called = true;
        throw new Error("should not fetch");
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, "crypto_disabled");
    assert.match(result.message, /not available right now/i);
    assert.equal(called, false);
    assert.equal(ledger.listOrdersByUser(42).length, 0);
  } finally {
    cleanup();
  }
});

test("invoice creation calls NOWPayments and stores a pending crypto order", async () => {
  const { ledger, cleanup } = tempDb();
  try {
    const now = 1_800_000_000_000;
    const requests = [];
    const result = await createCryptoInvoice({
      ledger,
      userId: 42,
      chatId: 420,
      packageId: "premium_30",
      config: testConfig({ prices: { premium_30: 4.25, premium_60: 9 } }),
      now,
      fetchImpl: async (url, init) => {
        requests.push({ url, init });
        return jsonResponse({
          id: "inv_123",
          order_id: "ignored",
          invoice_url: "https://nowpayments.io/payment/?iid=inv_123",
        });
      },
    });

    assert.equal(result.ok, true);
    assert.equal(result.invoiceId, "inv_123");
    assert.equal(result.invoiceUrl, "https://nowpayments.io/payment/?iid=inv_123");
    assert.equal(result.priceAmount, 4.25);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "https://np.example.test/v1/invoice");
    assert.equal(requests[0].init.method, "POST");
    assert.equal(requests[0].init.headers["x-api-key"], "test-api-key");
    assert.equal(requests[0].init.headers["content-type"], "application/json");
    const body = JSON.parse(requests[0].init.body);
    assert.equal(body.price_amount, 4.25);
    assert.equal(body.price_currency, "usd");
    assert.equal(body.order_id, result.order.payload);
    assert.match(body.order_description, /Digital goods/);
    assert.equal(body.ipn_callback_url, "https://bot.example.test/nowpayments/ipn");
    assert.equal(body.success_url, "https://example.test");
    assert.equal(body.cancel_url, "https://example.test");

    const stored = ledger.getOrderByPayload(result.order.payload);
    assert.equal(stored.method, "crypto");
    assert.equal(stored.status, "pending");
    assert.equal(stored.invoiceId, "inv_123");
    assert.equal(stored.priceAmount, 4.25);
    assert.equal(stored.priceCurrency, "usd");
    assert.equal(stored.chatId, 420);
    assert.equal(stored.expiresAt - stored.createdAt, 7 * DAY_MS);
  } finally {
    cleanup();
  }
});

test("invoice API failures cancel the pending order with a friendly error", async () => {
  const { ledger, cleanup } = tempDb();
  try {
    const rejected = await createCryptoInvoice({
      ledger,
      userId: 42,
      packageId: "premium_30",
      config: testConfig(),
      fetchImpl: async () => jsonResponse({ message: "invalid api key" }, { ok: false, status: 401 }),
    });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.code, "provider_error");
    assert.match(rejected.message, /could not create/i);
    const orders = ledger.listOrdersByUser(42);
    assert.equal(orders.length, 1);
    assert.equal(orders[0].status, "cancelled");

    const unreachable = await createCryptoInvoice({
      ledger,
      userId: 42,
      packageId: "premium_60",
      config: testConfig(),
      fetchImpl: async () => {
        throw new Error("network down");
      },
    });
    assert.equal(unreachable.ok, false);
    assert.equal(unreachable.code, "provider_unreachable");
    assert.equal(ledger.listOrdersByUser(42)[0].status, "cancelled");
  } finally {
    cleanup();
  }
});

test("IPN signatures sort keys recursively and verify with HMAC-SHA512", () => {
  const payload = {
    z: 1,
    a: { y: 2, b: { d: 4, c: 3 } },
    list: [{ b: 1, a: 2 }],
  };
  assert.equal(
    JSON.stringify(sortKeysDeep(payload)),
    '{"a":{"b":{"c":3,"d":4},"y":2},"list":[{"a":2,"b":1}],"z":1}',
  );

  const secret = "secret-123";
  const expected = createHmac("sha512", secret)
    .update('{"a":{"b":{"c":3,"d":4},"y":2},"list":[{"a":2,"b":1}],"z":1}')
    .digest("hex");
  assert.equal(signIpnPayload(payload, secret), expected);
  assert.equal(
    verifyIpnSignature({ rawBody: JSON.stringify(payload), signature: expected, secret }),
    true,
  );
  assert.equal(
    verifyIpnSignature({ rawBody: JSON.stringify(payload), signature: expected.toUpperCase(), secret }),
    true,
  );
  assert.equal(
    verifyIpnSignature({ rawBody: JSON.stringify({ ...payload, z: 2 }), signature: expected, secret }),
    false,
  );
  assert.equal(
    verifyIpnSignature({ rawBody: JSON.stringify(payload), signature: expected, secret: "wrong" }),
    false,
  );
  assert.equal(verifyIpnSignature({ rawBody: JSON.stringify(payload), signature: "", secret }), false);
  assert.equal(verifyIpnSignature({ rawBody: "not-json", signature: expected, secret }), false);
});

test("finished IPN grants premium once and repeats stay idempotent", async () => {
  const { ledger, cleanup } = tempDb();
  try {
    const now = 1_800_000_000_000;
    const config = testConfig();
    const created = await createCryptoInvoice({
      ledger,
      userId: 42,
      chatId: 42,
      packageId: "premium_30",
      config,
      now,
      fetchImpl: async () => jsonResponse({ id: "inv_done", invoice_url: "https://pay/inv_done" }),
    });
    assert.equal(created.ok, true);
    const ipn = {
      payment_id: 987654,
      payment_status: "finished",
      invoice_id: "inv_done",
      order_id: created.order.payload,
      pay_currency: "usdt",
      actually_paid: 5.02,
      price_amount: 5,
      price_currency: "usd",
    };
    const first = applyNowPaymentsUpdate({ ledger, payload: ipn, now: now + 1000 });
    assert.equal(first.ok, true);
    assert.equal(first.handled, true);
    assert.equal(first.duplicate, false);
    assert.equal(first.paid, true);
    assert.equal(first.order.status, "paid");
    assert.equal(first.order.paymentId, "987654");
    assert.equal(first.order.invoiceId, "inv_done");
    assert.equal(first.order.payCurrency, "usdt");
    assert.equal(first.order.actuallyPaid, 5.02);
    assert.equal(first.order.providerStatus, "finished");
    assert.equal(ledger.getEntitlement(42, "premium").expiresAt, now + 1000 + 30 * DAY_MS);

    const second = applyNowPaymentsUpdate({ ledger, payload: ipn, now: now + 5000 });
    assert.equal(second.ok, true);
    assert.equal(second.duplicate, true);
    assert.equal(ledger.getEntitlement(42, "premium").expiresAt, now + 1000 + 30 * DAY_MS);
    assert.equal(ledger.getStats().paidCount, 0);
    assert.equal(ledger.getStats().crypto.paidCount, 1);
    assert.equal(ledger.getStats().crypto.totalUsd, 5);
  } finally {
    cleanup();
  }
});

test("confirmed 2-month crypto payment grants 60 days Premium and stays out of Stars stats", async () => {
  const { ledger, cleanup } = tempDb();
  try {
    const now = 1_800_000_000_000;
    const created = await createCryptoInvoice({
      ledger,
      userId: 7,
      packageId: "premium_60",
      config: testConfig(),
      now,
      fetchImpl: async () => jsonResponse({ id: "inv_60", invoice_url: "https://pay/inv_60" }),
    });
    assert.equal(created.ok, true);
    assert.equal(created.priceAmount, 9);
    const result = applyNowPaymentsUpdate({
      ledger,
      payload: {
        payment_id: 111,
        payment_status: "confirmed",
        invoice_id: "inv_60",
        order_id: created.order.payload,
      },
      now: now + 500,
    });
    assert.equal(result.paid, true);
    assert.equal(ledger.getEntitlement(7, "premium").expiresAt, now + 500 + 60 * DAY_MS);
    assert.equal(ledger.getEntitlement(7, "supporter"), null);
    const stats = ledger.getStats();
    assert.equal(stats.paidCount, 0);
    assert.equal(stats.totalStars, 0);
    assert.equal(stats.crypto.paidCount, 1);
    assert.equal(stats.crypto.totalUsd, 9);
    assert.equal(stats.crypto.byPackage.premium_60.count, 1);
    assert.match(formatStats(stats), /Crypto \(NOWPayments\)/);
    assert.match(formatStats(stats), /\$9\.00/);
  } finally {
    cleanup();
  }
});

test("failed, expired, partially paid and refunded IPNs do not grant access", async () => {
  const { ledger, cleanup } = tempDb();
  try {
    const now = 1_800_000_000_000;
    const config = testConfig();
    async function newOrder(packageId, suffix) {
      const created = await createCryptoInvoice({
        ledger,
        userId: 55,
        packageId,
        config,
        now,
        fetchImpl: async () => jsonResponse({ id: `inv_${suffix}`, invoice_url: `https://pay/${suffix}` }),
      });
      return created.order;
    }

    const partial = await newOrder("premium_30", "partial");
    const partialResult = applyNowPaymentsUpdate({
      ledger,
      payload: {
        payment_id: 1,
        payment_status: "partially_paid",
        order_id: partial.payload,
        actually_paid: 1.5,
      },
      now: now + 100,
    });
    assert.equal(partialResult.handled, true);
    assert.equal(partialResult.order.status, "pending");
    assert.equal(partialResult.order.providerStatus, "partially_paid");
    assert.equal(partialResult.order.actuallyPaid, 1.5);
    assert.equal(ledger.getEntitlement(55, "premium"), null);

    const expired = await newOrder("premium_30", "expired");
    const expiredResult = applyNowPaymentsUpdate({
      ledger,
      payload: { payment_status: "expired", order_id: expired.payload, invoice_id: "inv_expired" },
      now: now + 200,
    });
    assert.equal(expiredResult.handled, true);
    assert.equal(expiredResult.order.status, "expired");
    assert.equal(ledger.getEntitlement(55, "premium"), null);

    const failed = await newOrder("premium_60", "failed");
    const failedResult = applyNowPaymentsUpdate({
      ledger,
      payload: { payment_status: "failed", order_id: failed.payload, payment_id: "22" },
      now: now + 300,
    });
    assert.equal(failedResult.order.status, "failed");
    assert.equal(ledger.getEntitlement(55, "supporter"), null);

    const refundedPending = await newOrder("premium_60", "refunded-pending");
    const refundedResult = applyNowPaymentsUpdate({
      ledger,
      payload: { payment_status: "refunded", order_id: refundedPending.payload },
      now: now + 400,
    });
    assert.equal(refundedResult.order.status, "refunded");
    assert.equal(ledger.getEntitlement(55, "premium"), null);

    const paid = await newOrder("premium_30", "paid-refund");
    applyNowPaymentsUpdate({
      ledger,
      payload: {
        payment_id: 333,
        payment_status: "finished",
        order_id: paid.payload,
        invoice_id: "inv_paid-refund",
      },
      now: now + 500,
    });
    assert.ok(ledger.getEntitlement(55, "premium"));
    const paidRefund = applyNowPaymentsUpdate({
      ledger,
      payload: {
        payment_id: 333,
        payment_status: "refunded",
        order_id: paid.payload,
        invoice_id: "inv_paid-refund",
      },
      now: now + 600,
    });
    assert.equal(paidRefund.handled, true);
    assert.equal(paidRefund.order.status, "refunded");
    assert.equal(ledger.getEntitlement(55, "premium"), null);
  } finally {
    cleanup();
  }
});

test("pending crypto orders reconcile via payment or invoice status endpoint", async () => {
  const { ledger, cleanup } = tempDb();
  try {
    const now = 1_800_000_000_000;
    const config = testConfig();
    const created = await createCryptoInvoice({
      ledger,
      userId: 88,
      packageId: "premium_30",
      config,
      now,
      fetchImpl: async () => jsonResponse({ id: "inv_pending", invoice_url: "https://pay/pending" }),
    });
    const calls = [];
    const result = await reconcilePendingCryptoOrders({
      ledger,
      userId: 88,
      config,
      now: now + 1000,
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        if (url.endsWith("/invoice/inv_pending")) {
          return jsonResponse({
            id: "inv_pending",
            payment_id: 4444,
            payment_status: "finished",
            order_id: created.order.payload,
            invoice_id: "inv_pending",
            pay_currency: "btc",
            actually_paid: 0.00012,
          });
        }
        throw new Error(`unexpected url ${url}`);
      },
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://np.example.test/v1/invoice/inv_pending");
    assert.equal(calls[0].init.headers["x-api-key"], "test-api-key");
    assert.equal(result.checked, 1);
    assert.equal(result.updated.length, 1);
    assert.equal(ledger.getOrderByPayload(created.order.payload).status, "paid");
    assert.equal(ledger.getOrderByPayload(created.order.payload).paymentId, "4444");
    assert.match(ledger.getOrderByPayload(created.order.payload).payCurrency, /btc/);
    assert.ok(ledger.getEntitlement(88, "premium"));

    const premiumBefore = ledger.getEntitlement(88, "premium").expiresAt;
    const second = await createCryptoInvoice({
      ledger,
      userId: 88,
      packageId: "premium_60",
      config,
      now,
      fetchImpl: async () =>
        jsonResponse({ id: "inv_second", invoice_url: "https://pay/second" }),
    });
    ledger.attachCryptoInvoice(second.order.payload, { invoiceId: "inv_second", paymentId: "5555" });
    const paymentResult = await reconcileCryptoOrder({
      ledger,
      order: ledger.getOrderByPayload(second.order.payload),
      config,
      now: now + 2000,
      fetchImpl: async (url) => {
        assert.equal(url, "https://np.example.test/v1/payment/5555");
        return jsonResponse({
          payment_id: 5555,
          payment_status: "confirmed",
          invoice_id: "inv_second",
          order_id: second.order.payload,
        });
      },
    });
    assert.equal(paymentResult.handled, true);
    assert.equal(paymentResult.order.status, "paid");
    assert.equal(
      ledger.getEntitlement(88, "premium").expiresAt,
      premiumBefore + 60 * DAY_MS,
    );

    const third = await createCryptoInvoice({
      ledger,
      userId: 88,
      packageId: "premium_60",
      config,
      now,
      fetchImpl: async () =>
        jsonResponse({ id: "inv_third", invoice_url: "https://pay/third" }),
    });
    const errorResult = await reconcileCryptoOrder({
      ledger,
      order: ledger.getOrderByPayload(third.order.payload),
      config,
      fetchImpl: async () => jsonResponse({ message: "boom" }, { ok: false, status: 500 }),
    });
    assert.equal(errorResult.ok, false);
    assert.equal(errorResult.checked, true);
    assert.equal(errorResult.reason, "provider_error");
    assert.equal(ledger.getOrderByPayload(third.order.payload).status, "pending");
  } finally {
    cleanup();
  }
});

test("IPN HTTP server rejects bad signatures and accepts valid signed events", async () => {
  const { ledger, cleanup } = tempDb();
  const now = 1_800_000_000_000;
  const config = testConfig({ ipnPath: "/nowpayments/ipn" });
  const created = await createCryptoInvoice({
    ledger,
    userId: 99,
    chatId: 99,
    packageId: "premium_30",
    config,
    now,
    fetchImpl: async () => jsonResponse({ id: "inv_http", invoice_url: "https://pay/http" }),
  });
  assert.equal(created.ok, true);

  const paidEvents = [];
  const server = createIpnServer({
    ledger,
    config,
    onOrderPaid: (result) => paidEvents.push(result),
    now: () => now + 1000,
    logger: { error() {} },
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const url = `http://127.0.0.1:${port}/nowpayments/ipn`;
  try {
    const ipn = {
      payment_id: 777,
      payment_status: "finished",
      invoice_id: "inv_http",
      order_id: created.order.payload,
      pay_currency: "eth",
      actually_paid: 0.02,
    };
    const raw = JSON.stringify(ipn);

    let response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-nowpayments-sig": "0".repeat(128),
      },
      body: raw,
    });
    assert.equal(response.status, 403);
    assert.equal(ledger.getOrderByPayload(created.order.payload).status, "pending");
    assert.equal(response.headers.get("content-type").includes("application/json"), true);

    response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-nowpayments-sig": signIpnPayload(ipn, config.ipnSecret),
      },
      body: raw,
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.handled, true);
    assert.equal(body.duplicate, false);
    assert.equal(ledger.getOrderByPayload(created.order.payload).status, "paid");
    assert.ok(ledger.getEntitlement(99, "premium"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(paidEvents.length, 1);

    response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-nowpayments-sig": signIpnPayload(ipn, config.ipnSecret),
      },
      body: raw,
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).duplicate, true);
    assert.equal(ledger.getEntitlement(99, "premium").expiresAt, now + 1000 + 30 * DAY_MS);

    response = await fetch(`http://127.0.0.1:${port}/wrong`, { method: "POST", body: raw });
    assert.equal(response.status, 404);

    response = await fetch(url, { method: "GET" });
    assert.equal(response.status, 405);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanup();
  }
});

test("existing Stars ledger databases migrate without losing rows", () => {
  const dir = mkdtempSync(join(tmpdir(), "coswaifus-migrate-"));
  const dbPath = join(dir, "payments.db");
  try {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        chat_id INTEGER,
        package_id TEXT NOT NULL,
        stars INTEGER NOT NULL,
        payload TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'paid', 'cancelled', 'expired')),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        paid_at INTEGER,
        telegram_payment_charge_id TEXT UNIQUE,
        provider_payment_charge_id TEXT
      );
      CREATE TABLE entitlements (
        user_id INTEGER NOT NULL,
        tier TEXT NOT NULL,
        expires_at INTEGER,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, tier)
      );
      CREATE TABLE refunds (
        telegram_payment_charge_id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        package_id TEXT NOT NULL,
        stars INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      INSERT INTO orders (user_id, chat_id, package_id, stars, payload, status, created_at, expires_at, paid_at, telegram_payment_charge_id)
      VALUES (42, 42, 'premium_30', 75, 'csw_premium_30_old', 'paid', 1000, 901000, 2000, 'old_charge');
      INSERT INTO orders (user_id, chat_id, package_id, stars, payload, status, created_at, expires_at)
      VALUES (43, 43, 'supporter', 25, 'csw_supporter_pending', 'pending', 1500, 901500);
    `);
    db.close();

    const ledger = openLedger({ path: dbPath });
    try {
      const paid = ledger.getOrderByPayload("csw_premium_30_old");
      assert.equal(paid.method, "stars");
      assert.equal(paid.status, "paid");
      assert.equal(paid.stars, 75);
      assert.equal(paid.telegramPaymentChargeId, "old_charge");
      assert.equal(paid.invoiceId, null);
      assert.equal(ledger.getOrderByChargeId("old_charge").id, paid.id);
      assert.equal(ledger.getOrderByPayload("csw_supporter_pending").status, "pending");
      assert.equal(ledger.getStats().paidCount, 1);
      assert.equal(ledger.getStats().totalStars, 75);

      const crypto = ledger.createOrder({
        userId: 44,
        packageId: "premium_30",
        stars: 75,
        payload: "csw_premium_30_crypto",
        method: "crypto",
        now: 3000,
      });
      assert.equal(crypto.method, "crypto");
      assert.equal(ledger.getStats().paidCount, 1);
      assert.equal(ledger.getStats().crypto.paidCount, 0);
    } finally {
      ledger.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("store UI exposes the two crypto Premium packages and refunds keep crypto Stars-only", () => {
  const packages = Object.values(PACKAGES);
  const crypto = {
    enabled: true,
    packages: CRYPTO_PACKAGE_LIST,
    prices: { premium_30: 5, premium_60: 9 },
  };
  const menu = formatStoreMenu({ packages, status: { purchases: [] }, crypto });
  assert.match(menu, /Telegram Stars/);
  assert.match(menu, /Crypto via NOWPayments/);
  assert.match(menu, /Premium 1 month \(30 days\)/);
  assert.match(menu, /Premium 2 months \(60 days\)/);
  assert.match(menu, /\$5\.00/);
  assert.match(menu, /\$9\.00/);
  const keyboard = storeKeyboard(packages, {
    cryptoPackages: CRYPTO_PACKAGE_LIST,
    cryptoPrices: crypto.prices,
  });
  const buttons = keyboard.inline_keyboard.flat();
  for (const id of ["supporter", "premium_30", "premium_90"]) {
    assert.ok(buttons.some((button) => button.callback_data === `pay:${id}`));
  }
  for (const id of ["premium_30", "premium_60"]) {
    assert.ok(buttons.some((button) => button.callback_data === `paycrypto:${id}`));
  }
  assert.equal(buttons.some((button) => button.callback_data === "paycrypto:supporter"), false);
  assert.equal(buttons.some((button) => button.callback_data === "paycrypto:premium_90"), false);
  assert.ok(buttons.some((button) => /Pay with crypto \(NOWPayments\)/.test(button.text)));

  const { ledger, cleanup } = tempDb();
  try {
    const order = ledger.createOrder({
      userId: 5,
      packageId: "premium_30",
      stars: 75,
      payload: "csw_premium_30_crypto_refund",
      method: "crypto",
      now: 1000,
    });
    ledger.attachCryptoInvoice(order.payload, {
      invoiceId: "inv_ref",
      paymentId: "pay_ref",
      priceAmount: 5,
      priceCurrency: "usd",
    });
    ledger.markCryptoOrderPaid({
      payload: order.payload,
      paymentId: "pay_ref",
      invoiceId: "inv_ref",
      now: 2000,
    });
    const plan = planRefund({ ledger, chargeId: "pay_ref" });
    assert.equal(plan.ok, false);
    assert.equal(plan.code, "crypto_refund_unsupported");
    assert.match(plan.message, /NOWPayments dashboard/);
    assert.match(plan.message, /Stars/);
    assert.equal(getPackage("premium_30").days, 30);
  } finally {
    cleanup();
  }
});
