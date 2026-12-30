import { randomBytes } from "node:crypto";
import { DEFAULT_ORDER_TTL_MS, DAY_MS } from "./ledger.js";

export const CURRENCY = "XTR";
export const ORDER_TTL_MS = DEFAULT_ORDER_TTL_MS;

export const PACKAGES = Object.freeze({
  supporter: Object.freeze({
    id: "supporter",
    tier: "supporter",
    emoji: "☕",
    name: "Supporter",
    title: "☕ Supporter",
    stars: 25,
    days: null,
    summary: "One-time payment · permanent Supporter badge",
    invoiceText: "Permanent ☕ Supporter badge in this bot.",
  }),
  premium_30: Object.freeze({
    id: "premium_30",
    tier: "premium",
    emoji: "💎",
    name: "Premium 30 days",
    title: "💎 Premium 30 days",
    stars: 75,
    days: 30,
    summary: "30 days of Premium · stacks with remaining time",
    invoiceText: "💎 Premium for 30 days: badge, active time and /status perks in this bot.",
  }),
  premium_90: Object.freeze({
    id: "premium_90",
    tier: "premium",
    emoji: "💎",
    name: "Premium 90 days",
    title: "💎 Premium 90 days",
    stars: 200,
    days: 90,
    summary: "90 days of Premium · better value, stacks with remaining time",
    invoiceText: "💎 Premium for 90 days: badge, active time and /status perks in this bot.",
  }),
});

export const PACKAGE_LIST = Object.freeze(Object.values(PACKAGES));

export const CRYPTO_PACKAGES = Object.freeze({
  premium_30: Object.freeze({
    id: "premium_30",
    tier: "premium",
    emoji: "💎",
    name: "Premium 1 month (30 days)",
    title: "💎 Premium 1 month (30 days)",
    cryptoLabel: "1 month",
    days: 30,
    summary: "30 days of Premium · stacks with remaining time",
    invoiceText: "💎 Premium for 30 days: badge, active time and /status perks in this bot.",
  }),
  premium_60: Object.freeze({
    id: "premium_60",
    tier: "premium",
    emoji: "💎",
    name: "Premium 2 months (60 days)",
    title: "💎 Premium 2 months (60 days)",
    cryptoLabel: "2 months",
    days: 60,
    summary: "60 days of Premium · stacks with remaining time",
    invoiceText: "💎 Premium for 60 days: badge, active time and /status perks in this bot.",
  }),
});

export const CRYPTO_PACKAGE_LIST = Object.freeze(Object.values(CRYPTO_PACKAGES));

export function getPackage(id) {
  const key = String(id ?? "");
  return PACKAGES[key] ?? CRYPTO_PACKAGES[key] ?? null;
}

export function getCryptoPackage(id) {
  return CRYPTO_PACKAGES[String(id ?? "")] ?? null;
}

export function createPayload(packageId, bytes = 12) {
  return `csw_${packageId}_${randomBytes(bytes).toString("hex")}`;
}

export function createOrder(
  ledger,
  {
    userId,
    chatId = null,
    packageId,
    method = "stars",
    stars = null,
    now = Date.now(),
    ttlMs = ORDER_TTL_MS,
  },
) {
  const pkg = getPackage(packageId);
  if (!pkg) throw new Error(`unknown package: ${packageId}`);
  if (userId === null || userId === undefined) throw new Error("userId is required");
  return ledger.createOrder({
    userId,
    chatId,
    packageId: pkg.id,
    stars: stars === null || stars === undefined ? pkg.stars ?? 0 : Number(stars),
    payload: createPayload(pkg.id),
    method,
    ttlMs,
    now,
  });
}

export function invoiceDescription(pkg) {
  return `${pkg.invoiceText} Digital goods, delivered in this bot. By paying you agree to /terms.`;
}

export function invoiceForOrder(order) {
  const pkg = getPackage(order?.packageId);
  if (!pkg) throw new Error(`unknown package: ${order?.packageId}`);
  return {
    title: pkg.title,
    description: invoiceDescription(pkg),
    payload: order.payload,
    currency: CURRENCY,
    prices: [{ label: pkg.title, amount: pkg.stars }],
    start_parameter: `buy-${pkg.id}`,
  };
}

export const PRE_CHECKOUT_ERRORS = Object.freeze({
  unknown_payload: "This invoice is no longer valid. Open /premium to get a fresh one.",
  order_not_pending: "This invoice has already been used or cancelled. Open /premium to get a fresh one.",
  wrong_user: "This invoice belongs to another account. Open /premium in your own chat to buy.",
  expired: "This invoice has expired. Open /premium to get a fresh one.",
  currency_mismatch: "This invoice must be paid in Telegram Stars (XTR).",
  amount_mismatch: "The price of this invoice no longer matches. Open /premium to get a fresh one.",
  package_missing: "This package is no longer available. Open /premium to see current packages.",
  internal_error: "Something went wrong while checking this order. Please try again from /premium.",
});

export const PAYMENT_FAILURES = Object.freeze({
  unknown_payload: "We could not match this payment to an order, so nothing was unlocked.",
  order_not_pending: "This order is no longer pending, so nothing was unlocked.",
  wrong_user: "This payment was sent from a different account, so nothing was unlocked.",
  expired: "This order had already expired when the payment arrived.",
  currency_mismatch: "The payment currency was not Telegram Stars (XTR).",
  amount_mismatch: "The paid amount did not match the order.",
  package_missing: "The package for this payment is no longer available.",
  missing_charge_id: "The payment is missing its Telegram charge id.",
  already_paid: "This invoice was already paid with a different charge.",
  invoice_failed: "We could not create your invoice right now. Please try again in a moment.",
  internal_error: "Something went wrong while recording your payment. Contact /paysupport with your charge id.",
  not_found: "No paid order matches that Telegram payment charge id.",
  missing_charge_id_input: "Provide a Telegram payment charge id: /refund <charge_id>.",
  crypto_refund_unsupported:
    "Crypto orders are refunded from the NOWPayments dashboard. /refund supports Telegram Stars charge ids only.",
  admin_only: "This command is for the bot owner only.",
});

export function failureMessage(code) {
  return PAYMENT_FAILURES[code] ?? PAYMENT_FAILURES.internal_error;
}

function reject(code) {
  return { ok: false, code, errorMessage: PRE_CHECKOUT_ERRORS[code] ?? PRE_CHECKOUT_ERRORS.internal_error };
}

export function validatePreCheckout({ query, order, now = Date.now() }) {
  if (!order) return reject("unknown_payload");
  const pkg = getPackage(order.packageId);
  if (!pkg) return reject("package_missing");
  if (Number(order.userId) !== Number(query?.from?.id)) return reject("wrong_user");
  if (order.status !== "pending") return reject("order_not_pending");
  if (Number(order.expiresAt) <= now) return reject("expired");
  if (query?.currency !== CURRENCY) return reject("currency_mismatch");
  if (Number(query?.total_amount) !== Number(order.stars)) return reject("amount_mismatch");
  return { ok: true, order, package: pkg };
}

export function handlePreCheckoutQuery({ ledger, query, now = Date.now() }) {
  const order = ledger.getOrderByPayload(query?.invoice_payload);
  const result = validatePreCheckout({ query, order, now });
  if (!result.ok && order && result.code === "expired" && order.status === "pending") {
    ledger.setOrderStatus(order.payload, "expired");
  }
  return result;
}

export function applyPurchase(ledger, order, now = Date.now()) {
  const pkg = getPackage(order?.packageId);
  if (!pkg) return null;
  if (pkg.tier === "supporter") {
    return ledger.grantEntitlement(order.userId, "supporter", { expiresAt: null, now });
  }
  if (pkg.days) {
    return ledger.extendEntitlement(order.userId, "premium", pkg.days, now);
  }
  return null;
}

function failPayment(code, order = null) {
  return { ok: false, code, order, message: failureMessage(code) };
}

export function validateSuccessfulPayment({ payment, fromUserId, order, now = Date.now() }) {
  if (!order) return failPayment("unknown_payload");
  if (order.status === "paid") {
    if (order.telegramPaymentChargeId && order.telegramPaymentChargeId === payment?.telegram_payment_charge_id) {
      return { ok: true, duplicate: true, order };
    }
    return failPayment("already_paid", order);
  }
  const pkg = getPackage(order.packageId);
  if (!pkg) return failPayment("package_missing", order);
  if (Number(order.userId) !== Number(fromUserId)) return failPayment("wrong_user", order);
  if (order.status !== "pending") return failPayment("order_not_pending", order);
  if (payment?.currency !== CURRENCY) return failPayment("currency_mismatch", order);
  if (Number(payment?.total_amount) !== Number(order.stars)) return failPayment("amount_mismatch", order);
  if (Number(order.expiresAt) <= now) return failPayment("expired", order);
  if (!payment?.telegram_payment_charge_id) return failPayment("missing_charge_id", order);
  return { ok: true, order, package: pkg, duplicate: false };
}

export function processSuccessfulPayment({ ledger, payment, fromUserId, now = Date.now() }) {
  const order = ledger.getOrderByPayload(payment?.invoice_payload);
  const check = validateSuccessfulPayment({ payment, fromUserId, order, now });

  if (!check.ok) {
    if (order && order.status === "pending" && check.code === "expired") {
      ledger.setOrderStatus(order.payload, "expired");
    }
    return check;
  }

  if (check.duplicate) {
    return {
      ok: true,
      duplicate: true,
      order,
      package: getPackage(order.packageId),
      status: ledger.getUserStatus(order.userId, now),
    };
  }

  const result = ledger.markOrderPaid({
    payload: order.payload,
    telegramPaymentChargeId: payment.telegram_payment_charge_id,
    providerPaymentChargeId: payment.provider_payment_charge_id ?? null,
    now,
    onPaid: (paidOrder) => applyPurchase(ledger, paidOrder, now),
  });

  if (!result.ok) {
    if (result.reason === "duplicate") {
      const duplicateOrder = result.order;
      return {
        ok: true,
        duplicate: true,
        order: duplicateOrder,
        package: getPackage(duplicateOrder.packageId),
        status: ledger.getUserStatus(duplicateOrder.userId, now),
      };
    }
    return failPayment(result.reason === "not_found" ? "unknown_payload" : "order_not_pending", result.order);
  }

  return {
    ok: true,
    duplicate: false,
    order: result.order,
    package: getPackage(result.order.packageId),
    status: ledger.getUserStatus(result.order.userId, now),
  };
}

export function refundEffect(ledger, { order, package: pkg, now = Date.now() }) {
  if (!order || !pkg) return null;
  if (pkg.tier === "supporter") {
    return ledger.revokeEntitlement(order.userId, "supporter") ? "revoked" : "none";
  }
  if (pkg.days) {
    const remaining = ledger.shortenEntitlement(order.userId, "premium", pkg.days, now);
    return remaining ? "shortened" : "revoked";
  }
  return null;
}

export function planRefund({ ledger, chargeId }) {
  const charge = String(chargeId ?? "").trim();
  if (!charge) return { ok: false, code: "missing_charge_id_input", message: failureMessage("missing_charge_id_input") };
  const existing = ledger.getRefund(charge);
  if (existing) {
    return { ok: true, duplicate: true, refund: existing, order: ledger.getOrderByChargeId(charge), package: getPackage(existing.packageId) };
  }
  const order = ledger.getOrderByChargeId(charge);
  if (!order || order.status !== "paid") {
    const cryptoOrder =
      ledger.getOrderByPaymentId(charge) ??
      ledger.getOrderByInvoiceId(charge) ??
      ledger.getOrderByPayload(charge);
    if (cryptoOrder && cryptoOrder.method === "crypto") {
      return {
        ok: false,
        code: "crypto_refund_unsupported",
        message: failureMessage("crypto_refund_unsupported"),
      };
    }
    return { ok: false, code: "not_found", message: failureMessage("not_found") };
  }
  const pkg = getPackage(order.packageId);
  if (!pkg) return { ok: false, code: "package_missing", message: failureMessage("package_missing") };
  return { ok: true, duplicate: false, order, package: pkg };
}

export function applyRefund({ ledger, order, now = Date.now() }) {
  const charge = order?.telegramPaymentChargeId;
  if (!charge) throw new Error("order has no telegram payment charge id");
  return ledger.transaction(() => {
    const existing = ledger.getRefund(charge);
    if (existing) {
      return { ok: true, duplicate: true, refund: existing, order, effect: "none" };
    }
    const pkg = getPackage(order.packageId);
    const refund = ledger.recordRefund({
      telegramPaymentChargeId: charge,
      userId: order.userId,
      packageId: order.packageId,
      stars: order.stars,
      now,
    });
    const effect = refundEffect(ledger, { order, package: pkg, now });
    return { ok: true, duplicate: false, refund, order, effect };
  });
}

export function parseAdminIds(raw = process.env.ADMIN_TELEGRAM_IDS) {
  const ids = new Set();
  for (const part of String(raw ?? "").split(",")) {
    const trimmed = part.trim();
    if (/^\d+$/.test(trimmed)) ids.add(Number(trimmed));
  }
  return ids;
}

export function isAdminUser(userId, raw = process.env.ADMIN_TELEGRAM_IDS) {
  if (userId === null || userId === undefined || userId === "") return false;
  return parseAdminIds(raw).has(Number(userId));
}

export function supportUsername(raw = process.env.SUPPORT_USERNAME) {
  const value = String(raw ?? "").trim().replace(/^@+/, "").replace(/^https?:\/\/(t\.me|telegram\.me)\//i, "");
  return /^[A-Za-z0-9_]{3,64}$/.test(value) ? value : "";
}

export { DAY_MS };
