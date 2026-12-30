import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openLedger, DAY_MS } from "../src/ledger.js";
import {
  PACKAGES,
  applyRefund,
  createOrder,
  createPayload,
  failureMessage,
  handlePreCheckoutQuery,
  invoiceForOrder,
  isAdminUser,
  parseAdminIds,
  planRefund,
  processSuccessfulPayment,
  supportUsername,
} from "../src/payments.js";
import {
  formatPaySupport,
  formatReceipt,
  formatStats,
  formatStatus,
  formatStoreMenu,
  formatTerms,
  mainMenuKeyboard,
  storeKeyboard,
} from "../src/format.js";

function tempDb() {
  const dir = mkdtempSync(join(tmpdir(), "coswaifus-payments-"));
  const ledger = openLedger({ path: join(dir, "nested", "payments.db") });
  return {
    ledger,
    cleanup() {
      ledger.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function preCheckout(ledger, overrides = {}, now = Date.now()) {
  const base = {
    from: { id: 42 },
    currency: "XTR",
    total_amount: 75,
    invoice_payload: "",
  };
  return handlePreCheckoutQuery({ ledger, query: { ...base, ...overrides }, now });
}

test("packages carry the agreed prices and terms", () => {
  assert.equal(PACKAGES.supporter.stars, 25);
  assert.equal(PACKAGES.supporter.days, null);
  assert.equal(PACKAGES.supporter.tier, "supporter");
  assert.equal(PACKAGES.premium_30.stars, 75);
  assert.equal(PACKAGES.premium_30.days, 30);
  assert.equal(PACKAGES.premium_90.stars, 200);
  assert.equal(PACKAGES.premium_90.days, 90);
});

test("invoice has the right XTR parameters and a random payload", () => {
  const { ledger, cleanup } = tempDb();
  try {
    const a = createOrder(ledger, { userId: 42, chatId: 42, packageId: "premium_30" });
    const b = createOrder(ledger, { userId: 42, chatId: 42, packageId: "premium_30" });
    assert.notEqual(a.payload, b.payload);
    assert.match(a.payload, /^csw_premium_30_[0-9a-f]{24}$/);
    assert.equal(a.status, "pending");
    assert.equal(a.stars, 75);
    assert.equal(a.expiresAt - a.createdAt, 15 * 60 * 1000);

    const invoice = invoiceForOrder(a);
    assert.equal(invoice.title, "💎 Premium 30 days");
    assert.match(invoice.description, /Digital goods/);
    assert.match(invoice.description, /\/terms/);
    assert.equal(invoice.currency, "XTR");
    assert.deepEqual(invoice.prices, [{ label: "💎 Premium 30 days", amount: 75 }]);
    assert.equal(Number.isInteger(invoice.prices[0].amount), true);
    assert.equal(invoice.start_parameter, "buy-premium_30");
    assert.equal("provider_token" in invoice, false);
  } finally {
    cleanup();
  }
});

test("payloads are unique across many orders", () => {
  const seen = new Set();
  for (let i = 0; i < 200; i += 1) seen.add(createPayload("supporter"));
  assert.equal(seen.size, 200);
});

test("pre-checkout approves a matching pending order", () => {
  const { ledger, cleanup } = tempDb();
  try {
    const order = createOrder(ledger, { userId: 42, packageId: "premium_30" });
    const result = preCheckout(ledger, { invoice_payload: order.payload, total_amount: 75 });
    assert.equal(result.ok, true);
    assert.equal(result.order.id, order.id);
  } finally {
    cleanup();
  }
});

test("pre-checkout rejects unknown, expired, mismatched, wrong user and wrong currency", () => {
  const { ledger, cleanup } = tempDb();
  try {
    const order = createOrder(ledger, { userId: 42, packageId: "premium_30" });
    const now = order.createdAt;

    let result = preCheckout(ledger, { invoice_payload: "nope", total_amount: 75 }, now);
    assert.equal(result.ok, false);
    assert.match(result.errorMessage, /no longer valid/);

    result = preCheckout(ledger, { invoice_payload: order.payload, total_amount: 74 }, now);
    assert.equal(result.ok, false);
    assert.match(result.errorMessage, /price/);

    result = preCheckout(ledger, { invoice_payload: order.payload, total_amount: 75, currency: "USD" }, now);
    assert.equal(result.ok, false);
    assert.match(result.errorMessage, /Telegram Stars/);

    result = preCheckout(ledger, { invoice_payload: order.payload, total_amount: 75, from: { id: 99 } }, now);
    assert.equal(result.ok, false);
    assert.match(result.errorMessage, /another account/);

    result = preCheckout(ledger, { invoice_payload: order.payload, total_amount: 75 }, order.expiresAt + 1);
    assert.equal(result.ok, false);
    assert.match(result.errorMessage, /expired/);
    assert.equal(ledger.getOrderByPayload(order.payload).status, "expired");
  } finally {
    cleanup();
  }
});

test("successful_payment activates entitlement once and ignores a repeated charge", () => {
  const { ledger, cleanup } = tempDb();
  try {
    const now = Date.now();
    const order = createOrder(ledger, { userId: 42, packageId: "premium_30", now });
    const payment = {
      currency: "XTR",
      total_amount: 75,
      invoice_payload: order.payload,
      telegram_payment_charge_id: "chg_1",
      provider_payment_charge_id: "prov_1",
    };

    const first = processSuccessfulPayment({ ledger, payment, fromUserId: 42, now: now + 1000 });
    assert.equal(first.ok, true);
    assert.equal(first.duplicate, false);
    assert.equal(ledger.getOrderByPayload(order.payload).status, "paid");
    assert.equal(ledger.getOrderByChargeId("chg_1").id, order.id);
    assert.equal(ledger.getEntitlement(42, "premium").expiresAt, now + 1000 + 30 * DAY_MS);

    const second = processSuccessfulPayment({ ledger, payment, fromUserId: 42, now: now + 2000 });
    assert.equal(second.ok, true);
    assert.equal(second.duplicate, true);
    assert.equal(ledger.getEntitlement(42, "premium").expiresAt, now + 1000 + 30 * DAY_MS);
    assert.equal(ledger.getStats().paidCount, 1);
  } finally {
    cleanup();
  }
});

test("successful_payment rejects bad payments without granting access", () => {
  const { ledger, cleanup } = tempDb();
  try {
    const now = Date.now();
    const order = createOrder(ledger, { userId: 42, packageId: "supporter", now });
    const payment = {
      currency: "XTR",
      total_amount: 25,
      invoice_payload: order.payload,
      telegram_payment_charge_id: "chg_bad",
    };

    assert.equal(processSuccessfulPayment({ ledger, payment: { ...payment, currency: "USD" }, fromUserId: 42, now }).ok, false);
    assert.equal(processSuccessfulPayment({ ledger, payment: { ...payment, total_amount: 26 }, fromUserId: 42, now }).ok, false);
    assert.equal(processSuccessfulPayment({ ledger, payment, fromUserId: 7, now }).ok, false);
    assert.equal(processSuccessfulPayment({ ledger, payment: { ...payment, invoice_payload: "x" }, fromUserId: 42, now }).ok, false);
    assert.equal(processSuccessfulPayment({ ledger, payment, fromUserId: 42, now: order.expiresAt + 1 }).ok, false);
    assert.equal(ledger.getEntitlement(42, "supporter"), null);
    assert.equal(ledger.getStats().paidCount, 0);
  } finally {
    cleanup();
  }
});

test("premium 30 and 90 stack on top of existing time", () => {
  const { ledger, cleanup } = tempDb();
  try {
    const now = Date.now();
    for (const packageId of ["premium_30", "premium_90"]) {
      const order = createOrder(ledger, { userId: 42, packageId, now });
      const result = processSuccessfulPayment({
        ledger,
        payment: {
          currency: "XTR",
          total_amount: order.stars,
          invoice_payload: order.payload,
          telegram_payment_charge_id: `chg_${packageId}`,
        },
        fromUserId: 42,
        now,
      });
      assert.equal(result.ok, true);
    }
    assert.equal(ledger.getEntitlement(42, "premium").expiresAt, now + 120 * DAY_MS);
  } finally {
    cleanup();
  }
});

test("supporter is permanent and a second supporter purchase does not extend premium", () => {
  const { ledger, cleanup } = tempDb();
  try {
    const now = Date.now();
    for (const charge of ["chg_s1", "chg_s2"]) {
      const order = createOrder(ledger, { userId: 42, packageId: "supporter", now });
      const result = processSuccessfulPayment({
        ledger,
        payment: {
          currency: "XTR",
          total_amount: 25,
          invoice_payload: order.payload,
          telegram_payment_charge_id: charge,
        },
        fromUserId: 42,
        now,
      });
      assert.equal(result.ok, true);
    }
    assert.equal(ledger.getEntitlement(42, "supporter").expiresAt, null);
    assert.equal(ledger.getEntitlement(42, "premium"), null);
    const status = ledger.getUserStatus(42, now + 365 * DAY_MS);
    assert.equal(status.supporter.permanent, true);
    assert.equal(status.supporter.active, true);
  } finally {
    cleanup();
  }
});

test("refund shortens stacked premium, revokes supporter and is idempotent", () => {
  const { ledger, cleanup } = tempDb();
  try {
    const now = Date.now();
    const first = createOrder(ledger, { userId: 42, packageId: "premium_30", now });
    const second = createOrder(ledger, { userId: 42, packageId: "premium_90", now });
    const payment = {
      currency: "XTR",
      total_amount: 75,
      invoice_payload: first.payload,
      telegram_payment_charge_id: "chg_refund",
    };
    processSuccessfulPayment({ ledger, payment, fromUserId: 42, now });
    processSuccessfulPayment({
      ledger,
      payment: { ...payment, total_amount: 200, invoice_payload: second.payload, telegram_payment_charge_id: "chg_90" },
      fromUserId: 42,
      now,
    });
    assert.equal(ledger.getEntitlement(42, "premium").expiresAt, now + 120 * DAY_MS);

    const plan = planRefund({ ledger, chargeId: "chg_refund" });
    assert.equal(plan.ok, true);
    const applied = applyRefund({ ledger, order: plan.order, now: now + DAY_MS });
    assert.equal(applied.effect, "shortened");
    assert.equal(ledger.getEntitlement(42, "premium").expiresAt, now + 90 * DAY_MS);
    assert.equal(ledger.getStats().refundCount, 1);

    const again = applyRefund({ ledger, order: plan.order, now: now + 2 * DAY_MS });
    assert.equal(again.duplicate, true);
    assert.equal(again.effect, "none");
    assert.equal(ledger.getEntitlement(42, "premium").expiresAt, now + 90 * DAY_MS);
    assert.equal(ledger.getStats().refundCount, 1);

    const supporter = createOrder(ledger, { userId: 42, packageId: "supporter", now });
    processSuccessfulPayment({
      ledger,
      payment: { ...payment, total_amount: 25, invoice_payload: supporter.payload, telegram_payment_charge_id: "chg_sup" },
      fromUserId: 42,
      now,
    });
    const supporterPlan = planRefund({ ledger, chargeId: "chg_sup" });
    const supporterRefund = applyRefund({ ledger, order: supporterPlan.order, now });
    assert.equal(supporterRefund.effect, "revoked");
    assert.equal(ledger.getEntitlement(42, "supporter"), null);
  } finally {
    cleanup();
  }
});

test("refund that would leave no time removes premium entirely", () => {
  const { ledger, cleanup } = tempDb();
  try {
    const now = Date.now();
    const order = createOrder(ledger, { userId: 7, packageId: "premium_30", now });
    processSuccessfulPayment({
      ledger,
      payment: {
        currency: "XTR",
        total_amount: 75,
        invoice_payload: order.payload,
        telegram_payment_charge_id: "chg_short",
      },
      fromUserId: 7,
      now,
    });
    const plan = planRefund({ ledger, chargeId: "chg_short" });
    const applied = applyRefund({ ledger, order: plan.order, now: now + 10 * DAY_MS });
    assert.equal(applied.effect, "revoked");
    assert.equal(ledger.getEntitlement(7, "premium"), null);
  } finally {
    cleanup();
  }
});

test("planRefund rejects unknown charge ids", () => {
  const { ledger, cleanup } = tempDb();
  try {
    assert.equal(planRefund({ ledger, chargeId: "" }).code, "missing_charge_id_input");
    assert.equal(planRefund({ ledger, chargeId: "missing" }).code, "not_found");
  } finally {
    cleanup();
  }
});

test("admin guard parses ids and rejects non-admins", () => {
  assert.deepEqual([...parseAdminIds("7181808530, 123, abc, 55")], [7181808530, 123, 55]);
  assert.equal(isAdminUser(7181808530, "7181808530"), true);
  assert.equal(isAdminUser(42, "7181808530"), false);
  assert.equal(isAdminUser(undefined, "7181808530"), false);
  assert.equal(isAdminUser(42, ""), false);
});

test("stats summarize paid transactions, stars, refunds and packages", () => {
  const { ledger, cleanup } = tempDb();
  try {
    const now = Date.now();
    for (const [index, packageId] of ["premium_30", "premium_90", "premium_30"].entries()) {
      const order = createOrder(ledger, { userId: 100 + index, packageId, now });
      processSuccessfulPayment({
        ledger,
        payment: {
          currency: "XTR",
          total_amount: order.stars,
          invoice_payload: order.payload,
          telegram_payment_charge_id: `chg_${index}`,
        },
        fromUserId: 100 + index,
        now,
      });
    }
    createOrder(ledger, { userId: 200, packageId: "supporter", now });
    const stats = ledger.getStats();
    assert.equal(stats.paidCount, 3);
    assert.equal(stats.totalStars, 350);
    assert.equal(stats.pendingCount, 1);
    assert.equal(stats.refundCount, 0);
    assert.equal(stats.byPackage.premium_30.count, 2);
    assert.equal(stats.byPackage.premium_90.stars, 200);
    assert.match(formatStats(stats), /350/);
  } finally {
    cleanup();
  }
});

test("format helpers render store, status, receipt, terms and support", () => {
  const menu = formatStoreMenu({ packages: Object.values(PACKAGES), status: { purchases: [] } });
  assert.match(menu, /Coswaifus Premium/);
  assert.match(menu, /75/);
  assert.match(menu, /200/);
  assert.match(menu, /25/);

  const keyboard = storeKeyboard(Object.values(PACKAGES));
  const callbacks = keyboard.inline_keyboard.flat().map((b) => b.callback_data);
  for (const id of ["pay:supporter", "pay:premium_30", "pay:premium_90"]) {
    assert.ok(callbacks.includes(id), `missing ${id}`);
  }
  assert.ok(mainMenuKeyboard().inline_keyboard.flat().some((b) => b.callback_data === "act:store"));

  const status = formatStatus({
    status: {
      supporter: { active: true, permanent: true },
      premium: { active: true, expiresAt: Date.now() + 5 * DAY_MS },
      purchases: [{ packageId: "premium_30", stars: 75, paidAt: Date.now(), telegramPaymentChargeId: "chg<1>" }],
    },
  });
  assert.match(status, /Supporter/);
  assert.match(status, /Premium/);
  assert.match(status, /chg&lt;1&gt;/);

  const receipt = formatReceipt({
    order: { packageId: "premium_30", stars: 75, telegramPaymentChargeId: "chg_1" },
    package: PACKAGES.premium_30,
    status: { premium: { expiresAt: Date.now() + 30 * DAY_MS } },
  });
  assert.match(receipt, /Payment received/);
  assert.match(receipt, /chg_1/);

  const terms = formatTerms();
  assert.match(terms, /Digital goods/);
  assert.match(terms, /Telegram support/);
  assert.match(terms, /\/paysupport/);

  const noHandle = formatPaySupport({});
  assert.match(noHandle, /contact the bot owner/i);
  assert.doesNotMatch(noHandle, /@\w/);
  assert.match(formatPaySupport({ supportUsername: "@coswaifus_help" }), /@coswaifus_help/);
  assert.equal(supportUsername("  @coswaifus_help "), "coswaifus_help");
  assert.equal(supportUsername(""), "");
  assert.match(failureMessage("amount_mismatch"), /did not match/);
});
