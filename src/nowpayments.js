import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import {
  DAY_MS,
  applyPurchase,
  createOrder,
  getCryptoPackage,
  getPackage,
  invoiceDescription,
  refundEffect,
} from "./payments.js";

export const DEFAULT_NOWPAYMENTS_API_BASE = "https://api.nowpayments.io/v1";
export const DEFAULT_IPN_PORT = 5288;
export const DEFAULT_IPN_PATH = "/nowpayments/ipn";
export const CRYPTO_ORDER_TTL_MS = 7 * DAY_MS;

export const DEFAULT_USD_PRICES = Object.freeze({
  premium_30: 5,
  premium_60: 9,
});

export const CRYPTO_FAILURES = Object.freeze({
  crypto_disabled:
    "Crypto payments are not available right now. Please use Telegram Stars or try again later.",
  package_missing: "This package is no longer available. Open /premium to see current packages.",
  price_unavailable:
    "The crypto price for this package is not configured. Please use Telegram Stars or contact /paysupport.",
  provider_error:
    "We could not create your crypto invoice right now. Please try again in a moment or use Telegram Stars.",
  provider_unreachable:
    "Could not reach the crypto payment provider right now. Please try again in a moment.",
  provider_rejected: "The crypto payment provider rejected this order. Please try again later.",
});

function normalizePath(value) {
  const raw = String(value ?? "").trim() || DEFAULT_IPN_PATH;
  const withSlash = raw.startsWith("/") ? raw : `/${raw}`;
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, "") : withSlash;
}

function parseUsdPrice(raw, fallback) {
  if (raw === null || raw === undefined || String(raw).trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return value;
}

function parsePort(raw, fallback) {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) return fallback;
  return value;
}

export function loadNowPaymentsConfig(env = process.env) {
  const apiKey = String(env.NOWPAYMENTS_API_KEY ?? "").trim();
  const ipnSecret = String(env.NOWPAYMENTS_IPN_SECRET ?? "").trim();
  const configuredBase = String(env.NOWPAYMENTS_API_BASE ?? "").trim();
  const apiBase = (configuredBase || DEFAULT_NOWPAYMENTS_API_BASE).replace(/\/+$/, "");
  const ipnUrl = String(env.NOWPAYMENTS_IPN_URL ?? "").trim();
  const ipnPort = parsePort(env.NOWPAYMENTS_IPN_PORT, DEFAULT_IPN_PORT);
  const ipnPath = normalizePath(env.NOWPAYMENTS_IPN_PATH ?? DEFAULT_IPN_PATH);
  const publicUrl = String(env.COSWAIFUS_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  const successUrl = String(env.NOWPAYMENTS_SUCCESS_URL ?? "").trim() || publicUrl || "https://t.me";
  const cancelUrl = String(env.NOWPAYMENTS_CANCEL_URL ?? "").trim() || publicUrl || "https://t.me";

  const prices = {};
  for (const [packageId, fallback] of Object.entries(DEFAULT_USD_PRICES)) {
    const key = `NOWPAYMENTS_PRICE_${packageId.toUpperCase()}`;
    prices[packageId] = parseUsdPrice(env[key], fallback);
  }

  return {
    apiKey,
    ipnSecret,
    apiBase,
    ipnUrl,
    ipnPort,
    ipnPath,
    prices,
    successUrl,
    cancelUrl,
    enabled: Boolean(apiKey),
  };
}

export function cryptoPrice(config, packageId) {
  const id = String(packageId ?? "");
  const configured = config?.prices?.[id];
  if (configured !== undefined && configured !== null && Number.isFinite(Number(configured))) {
    return Number(configured);
  }
  return DEFAULT_USD_PRICES[id] ?? null;
}

export function formatUsd(amount) {
  const value = Number(amount);
  return Number.isFinite(value) ? value.toFixed(2) : "0.00";
}

export function sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === "object") {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = sortKeysDeep(value[key]);
    }
    return sorted;
  }
  return value;
}

export function signIpnPayload(payload, secret) {
  return createHmac("sha512", String(secret ?? ""))
    .update(JSON.stringify(sortKeysDeep(payload)))
    .digest("hex");
}

function parseRawBody(rawBody) {
  if (Buffer.isBuffer(rawBody)) return JSON.parse(rawBody.toString("utf8"));
  if (typeof rawBody === "string") return JSON.parse(rawBody);
  return rawBody;
}

export function verifyIpnSignature({ rawBody, signature, secret }) {
  if (!secret || !signature) return false;
  let payload;
  try {
    payload = parseRawBody(rawBody);
  } catch {
    return false;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;

  const header = Array.isArray(signature) ? signature[0] : signature;
  const received = String(header ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{128}$/.test(received)) return false;

  const expected = signIpnPayload(payload, secret);
  const expectedBuffer = Buffer.from(expected, "hex");
  const receivedBuffer = Buffer.from(received, "hex");
  if (expectedBuffer.length !== receivedBuffer.length) return false;
  return timingSafeEqual(expectedBuffer, receivedBuffer);
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function stringOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  return String(value);
}

function normalizeStatus(value) {
  return String(value ?? "").trim().toLowerCase();
}

const PAID_STATUSES = new Set(["finished", "confirmed"]);
const REFUNDED_STATUSES = new Set(["refunded"]);
const FAILED_STATUSES = new Set(["failed", "expired"]);
const PENDING_STATUSES = new Set(["waiting", "confirming", "sending", "partially_paid"]);

export function applyNowPaymentsUpdate({ ledger, payload, order = null, now = Date.now() }) {
  let target = order;
  if (!target && payload?.order_id) target = ledger.getOrderByPayload(payload.order_id);
  if (!target && payload?.invoice_id) target = ledger.getOrderByInvoiceId(payload.invoice_id);
  if (!target && payload?.payment_id) target = ledger.getOrderByPaymentId(payload.payment_id);
  if (!target) return { ok: true, handled: false, reason: "order_not_found", order: null };
  if (target.method !== "crypto") {
    return { ok: true, handled: false, reason: "not_crypto_order", order: target };
  }

  const providerStatus = normalizeStatus(payload?.payment_status ?? payload?.status);
  const paymentId = stringOrNull(payload?.payment_id);
  const invoiceId = stringOrNull(payload?.invoice_id) ?? target.invoiceId ?? null;
  const payCurrency = stringOrNull(payload?.pay_currency);
  const actuallyPaid = numberOrNull(payload?.actually_paid);

  if (PAID_STATUSES.has(providerStatus)) {
    const result = ledger.markCryptoOrderPaid({
      payload: target.payload,
      paymentId,
      invoiceId,
      payCurrency,
      actuallyPaid,
      providerStatus,
      now,
      onPaid: (paidOrder) => applyPurchase(ledger, paidOrder, now),
    });
    if (result.ok) {
      return {
        ok: true,
        handled: true,
        duplicate: false,
        paid: true,
        status: result.order.status,
        providerStatus,
        order: result.order,
        package: getPackage(result.order.packageId),
      };
    }
    if (result.reason === "duplicate") {
      return {
        ok: true,
        handled: true,
        duplicate: true,
        paid: true,
        status: result.order.status,
        providerStatus,
        order: result.order,
        package: getPackage(result.order.packageId),
      };
    }
    return {
      ok: true,
      handled: false,
      duplicate: result.reason === "duplicate_payment",
      reason: result.reason,
      order: result.order ?? target,
    };
  }

  if (REFUNDED_STATUSES.has(providerStatus)) {
    const wasPaid = target.status === "paid";
    const result = ledger.setCryptoOrderStatus({
      payload: target.payload,
      status: "refunded",
      paymentId,
      invoiceId,
      payCurrency,
      actuallyPaid,
      providerStatus,
      fromStatuses: ["pending", "paid"],
      now,
      onTransition: wasPaid
        ? (updated) => {
            const pkg = getPackage(updated.packageId);
            if (pkg) refundEffect(ledger, { order: updated, package: pkg, now });
          }
        : null,
    });
    if (!result.ok) {
      return {
        ok: true,
        handled: false,
        duplicate: result.reason === "duplicate",
        reason: result.reason,
        order: result.order ?? target,
      };
    }
    return {
      ok: true,
      handled: true,
      duplicate: false,
      status: result.order.status,
      providerStatus,
      order: result.order,
      package: getPackage(result.order.packageId),
    };
  }

  if (FAILED_STATUSES.has(providerStatus)) {
    const result = ledger.setCryptoOrderStatus({
      payload: target.payload,
      status: providerStatus,
      paymentId,
      invoiceId,
      payCurrency,
      actuallyPaid,
      providerStatus,
      fromStatuses: ["pending"],
      now,
    });
    if (!result.ok) {
      return {
        ok: true,
        handled: false,
        duplicate: result.reason === "duplicate",
        reason: result.reason,
        status: result.order?.status ?? target.status,
        providerStatus,
        order: result.order ?? target,
      };
    }
    return {
      ok: true,
      handled: true,
      duplicate: false,
      status: result.order.status,
      providerStatus,
      order: result.order,
      package: getPackage(result.order.packageId),
    };
  }

  if (PENDING_STATUSES.has(providerStatus) || target.status === "pending") {
    const updated = ledger.recordCryptoProviderUpdate({
      payload: target.payload,
      providerStatus: providerStatus || null,
      paymentId,
      invoiceId,
      payCurrency,
      actuallyPaid,
      now,
    });
    return {
      ok: true,
      handled: PENDING_STATUSES.has(providerStatus),
      duplicate: false,
      pending: true,
      status: updated?.status ?? target.status,
      providerStatus,
      reason: PENDING_STATUSES.has(providerStatus) ? undefined : "unknown_status",
      order: updated ?? target,
    };
  }

  return {
    ok: true,
    handled: false,
    duplicate: false,
    reason: "unknown_status",
    providerStatus,
    order: target,
  };
}

export async function createCryptoInvoice({
  ledger,
  userId,
  chatId = null,
  packageId,
  config = loadNowPaymentsConfig(),
  fetchImpl = globalThis.fetch,
  now = Date.now(),
}) {
  const pkg = getCryptoPackage(packageId);
  if (!pkg) {
    return { ok: false, code: "package_missing", message: CRYPTO_FAILURES.package_missing };
  }
  if (!config?.apiKey) {
    return { ok: false, code: "crypto_disabled", message: CRYPTO_FAILURES.crypto_disabled };
  }
  if (typeof fetchImpl !== "function") {
    return { ok: false, code: "provider_error", message: CRYPTO_FAILURES.provider_error };
  }
  const priceAmount = cryptoPrice(config, pkg.id);
  if (priceAmount === null || !Number.isFinite(Number(priceAmount)) || Number(priceAmount) <= 0) {
    return { ok: false, code: "price_unavailable", message: CRYPTO_FAILURES.price_unavailable };
  }

  const order = createOrder(ledger, {
    userId,
    chatId,
    packageId: pkg.id,
    method: "crypto",
    stars: 0,
    ttlMs: CRYPTO_ORDER_TTL_MS,
    now,
  });

  const body = {
    price_amount: Number(priceAmount),
    price_currency: "usd",
    order_id: order.payload,
    order_description: invoiceDescription(pkg),
    ...(config.ipnUrl ? { ipn_callback_url: config.ipnUrl } : {}),
    success_url: config.successUrl,
    cancel_url: config.cancelUrl,
  };

  let response;
  try {
    response = await fetchImpl(`${config.apiBase}/invoice`, {
      method: "POST",
      headers: {
        "x-api-key": config.apiKey,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch {
    ledger.setOrderStatus(order.payload, "cancelled", { now });
    return { ok: false, code: "provider_unreachable", message: CRYPTO_FAILURES.provider_unreachable };
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response?.ok || !data?.invoice_url || data?.id === null || data?.id === undefined) {
    ledger.setOrderStatus(order.payload, "cancelled", { now });
    return {
      ok: false,
      code: "provider_error",
      message: CRYPTO_FAILURES.provider_error,
      httpStatus: response?.status ?? null,
    };
  }

  const invoiceId = String(data.id);
  const updated = ledger.attachCryptoInvoice(order.payload, {
    invoiceId,
    priceAmount,
    priceCurrency: "usd",
    now,
  });

  return {
    ok: true,
    order: updated,
    package: pkg,
    invoiceId,
    invoiceUrl: String(data.invoice_url),
    priceAmount: Number(priceAmount),
    priceCurrency: "usd",
  };
}

export async function reconcileCryptoOrder({
  ledger,
  order,
  config = loadNowPaymentsConfig(),
  fetchImpl = globalThis.fetch,
  now = Date.now(),
}) {
  if (!config?.apiKey || !order || order.method !== "crypto" || order.status !== "pending") {
    return { ok: true, checked: false, handled: false, order };
  }
  if (typeof fetchImpl !== "function") {
    return { ok: false, checked: false, handled: false, order, reason: "fetch_unavailable" };
  }

  let path = null;
  if (order.paymentId) {
    path = `/payment/${encodeURIComponent(order.paymentId)}`;
  } else if (order.invoiceId) {
    path = `/invoice/${encodeURIComponent(order.invoiceId)}`;
  }
  if (!path) return { ok: true, checked: false, handled: false, order };

  let response;
  try {
    response = await fetchImpl(`${config.apiBase}${path}`, {
      headers: { "x-api-key": config.apiKey },
    });
  } catch {
    return { ok: false, checked: true, handled: false, order, reason: "fetch_failed" };
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response?.ok || !data || typeof data !== "object") {
    return {
      ok: false,
      checked: true,
      handled: false,
      order,
      reason: "provider_error",
      httpStatus: response?.status ?? null,
    };
  }

  const payload = {
    ...data,
    order_id: data.order_id ?? order.payload,
    invoice_id: data.invoice_id ?? order.invoiceId,
    payment_id: data.payment_id ?? order.paymentId,
  };
  const result = applyNowPaymentsUpdate({ ledger, payload, order, now });
  return { ...result, checked: true };
}

export async function reconcilePendingCryptoOrders({
  ledger,
  userId,
  config = loadNowPaymentsConfig(),
  fetchImpl = globalThis.fetch,
  now = Date.now(),
}) {
  if (!config?.apiKey) return { checked: 0, updated: [] };
  const orders = ledger.listPendingCryptoOrdersByUser(userId, { limit: 5 });
  const updated = [];
  let checked = 0;
  for (const order of orders) {
    const result = await reconcileCryptoOrder({ ledger, order, config, fetchImpl, now });
    if (result.checked) checked += 1;
    if (result.ok && result.handled && !result.duplicate && result.order?.status === "paid") {
      updated.push(result);
    }
  }
  return { checked, updated };
}

function readRequestBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        const error = new Error("body_too_large");
        error.code = "BODY_TOO_LARGE";
        reject(error);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

export function createIpnRequestHandler({
  ledger,
  config = loadNowPaymentsConfig(),
  onOrderPaid = null,
  now = () => Date.now(),
  logger = console,
} = {}) {
  return async function handleIpnRequest(req, res) {
    let pathname = "/";
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      pathname = req.url ?? "/";
    }
    if (pathname !== config.ipnPath) {
      sendJson(res, 404, { ok: false, error: "not_found" });
      return;
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "method_not_allowed" });
      return;
    }

    let rawBody;
    try {
      rawBody = await readRequestBody(req);
    } catch (error) {
      if (error?.code === "BODY_TOO_LARGE") {
        sendJson(res, 413, { ok: false, error: "payload_too_large" });
        return;
      }
      sendJson(res, 400, { ok: false, error: "bad_request" });
      return;
    }

    const signature = req.headers?.["x-nowpayments-sig"];
    if (!verifyIpnSignature({ rawBody, signature, secret: config.ipnSecret })) {
      sendJson(res, 403, { ok: false, error: "invalid_signature" });
      return;
    }

    let payload;
    try {
      payload = JSON.parse(rawBody.toString("utf8"));
    } catch {
      sendJson(res, 400, { ok: false, error: "invalid_json" });
      return;
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      sendJson(res, 400, { ok: false, error: "invalid_payload" });
      return;
    }

    try {
      const result = applyNowPaymentsUpdate({ ledger, payload, now: now() });
      if (result.paid && !result.duplicate && typeof onOrderPaid === "function") {
        Promise.resolve(onOrderPaid(result)).catch(() => {});
      }
      sendJson(res, 200, {
        ok: true,
        handled: Boolean(result.handled),
        duplicate: Boolean(result.duplicate),
        status: result.order?.status ?? result.status ?? null,
      });
    } catch (error) {
      logger?.error?.("NOWPayments IPN processing failed:", error?.message ?? "unknown error");
      sendJson(res, 500, { ok: false, error: "internal_error" });
    }
  };
}

export function createIpnServer(options = {}) {
  return createServer(createIpnRequestHandler(options));
}
