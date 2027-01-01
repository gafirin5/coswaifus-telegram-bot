import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_ORDER_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_DB_PATH = "data/payments.db";

const BASE_SCHEMA = `
CREATE TABLE IF NOT EXISTS entitlements (
  user_id INTEGER NOT NULL,
  tier TEXT NOT NULL,
  expires_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, tier)
);

CREATE TABLE IF NOT EXISTS refunds (
  telegram_payment_charge_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  package_id TEXT NOT NULL,
  stars INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_refunds_user_id ON refunds(user_id);
`;

const ORDERS_TABLE = `
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  chat_id INTEGER,
  package_id TEXT NOT NULL,
  stars INTEGER NOT NULL,
  payload TEXT NOT NULL UNIQUE,
  method TEXT NOT NULL DEFAULT 'stars',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'cancelled', 'expired', 'failed', 'refunded')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  paid_at INTEGER,
  updated_at INTEGER,
  telegram_payment_charge_id TEXT UNIQUE,
  provider_payment_charge_id TEXT,
  invoice_id TEXT,
  payment_id TEXT,
  pay_currency TEXT,
  actually_paid REAL,
  provider_status TEXT,
  price_amount REAL,
  price_currency TEXT
);
`;

const ORDER_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders(user_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_method ON orders(method);
CREATE INDEX IF NOT EXISTS idx_orders_invoice_id ON orders(invoice_id);
CREATE INDEX IF NOT EXISTS idx_orders_payment_id ON orders(payment_id);
`;

const ORDER_COLUMNS = [
  "id",
  "user_id",
  "chat_id",
  "package_id",
  "stars",
  "payload",
  "method",
  "status",
  "created_at",
  "expires_at",
  "paid_at",
  "updated_at",
  "telegram_payment_charge_id",
  "provider_payment_charge_id",
  "invoice_id",
  "payment_id",
  "pay_currency",
  "actually_paid",
  "provider_status",
  "price_amount",
  "price_currency",
];

function migrateOrders(db) {
  const existing = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'orders'")
    .get();
  if (!existing) {
    db.exec(ORDERS_TABLE);
    db.exec(ORDER_INDEXES);
    return;
  }

  const columns = db.prepare("PRAGMA table_info(orders)").all().map((row) => row.name);
  const needsRebuild =
    !columns.includes("method") ||
    !columns.includes("provider_status") ||
    !columns.includes("invoice_id") ||
    !/refunded/i.test(existing.sql ?? "");
  if (!needsRebuild) {
    db.exec(ORDER_INDEXES);
    return;
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec("DROP INDEX IF EXISTS idx_orders_user_id");
    db.exec("DROP INDEX IF EXISTS idx_orders_status");
    db.exec("DROP INDEX IF EXISTS idx_orders_method");
    db.exec("DROP INDEX IF EXISTS idx_orders_invoice_id");
    db.exec("DROP INDEX IF EXISTS idx_orders_payment_id");
    db.exec("ALTER TABLE orders RENAME TO orders_legacy");
    db.exec(ORDERS_TABLE);

    const source = (name, fallback) => (columns.includes(name) ? `"${name}"` : fallback);
    const selectList = [
      source("id", "NULL"),
      source("user_id", "0"),
      source("chat_id", "NULL"),
      source("package_id", "'unknown'"),
      source("stars", "0"),
      source("payload", "printf('legacy_%s', rowid)"),
      source("method", "'stars'"),
      source("status", "'pending'"),
      source("created_at", "0"),
      source("expires_at", "0"),
      source("paid_at", "NULL"),
      source("updated_at", "COALESCE(paid_at, created_at)"),
      source("telegram_payment_charge_id", "NULL"),
      source("provider_payment_charge_id", "NULL"),
      source("invoice_id", "NULL"),
      source("payment_id", "NULL"),
      source("pay_currency", "NULL"),
      source("actually_paid", "NULL"),
      source("provider_status", "NULL"),
      source("price_amount", "NULL"),
      source("price_currency", "NULL"),
    ].join(", ");

    db.exec(
      `INSERT INTO orders (${ORDER_COLUMNS.join(", ")})
       SELECT ${selectList} FROM orders_legacy`,
    );
    db.exec("DROP TABLE orders_legacy");
    db.exec(ORDER_INDEXES);
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* ignore rollback failure */
    }
    throw error;
  }
}

function mapOrder(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    chatId: row.chat_id === null || row.chat_id === undefined ? null : Number(row.chat_id),
    packageId: row.package_id,
    stars: Number(row.stars),
    payload: row.payload,
    method: row.method ?? "stars",
    status: row.status,
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at),
    paidAt: row.paid_at === null || row.paid_at === undefined ? null : Number(row.paid_at),
    updatedAt: row.updated_at === null || row.updated_at === undefined ? null : Number(row.updated_at),
    telegramPaymentChargeId: row.telegram_payment_charge_id ?? null,
    providerPaymentChargeId: row.provider_payment_charge_id ?? null,
    invoiceId: row.invoice_id ?? null,
    paymentId: row.payment_id ?? null,
    payCurrency: row.pay_currency ?? null,
    actuallyPaid:
      row.actually_paid === null || row.actually_paid === undefined
        ? null
        : Number(row.actually_paid),
    providerStatus: row.provider_status ?? null,
    priceAmount:
      row.price_amount === null || row.price_amount === undefined
        ? null
        : Number(row.price_amount),
    priceCurrency: row.price_currency ?? null,
  };
}

function mapEntitlement(row) {
  if (!row) return null;
  return {
    userId: Number(row.user_id),
    tier: row.tier,
    expiresAt: row.expires_at === null || row.expires_at === undefined ? null : Number(row.expires_at),
    updatedAt: Number(row.updated_at),
  };
}

function mapRefund(row) {
  if (!row) return null;
  return {
    telegramPaymentChargeId: row.telegram_payment_charge_id,
    userId: Number(row.user_id),
    packageId: row.package_id,
    stars: Number(row.stars),
    createdAt: Number(row.created_at),
  };
}

export function openLedger({
  path = process.env.PAYMENTS_DB_PATH || DEFAULT_DB_PATH,
} = {}) {
  const dbPath = path === ":memory:" ? ":memory:" : resolve(path);
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec(BASE_SCHEMA);
  migrateOrders(db);

  const statements = {
    insertOrder: db.prepare(
      `INSERT INTO orders (user_id, chat_id, package_id, stars, payload, method, status, created_at, expires_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    ),
    orderByPayload: db.prepare("SELECT * FROM orders WHERE payload = ?"),
    orderByChargeId: db.prepare("SELECT * FROM orders WHERE telegram_payment_charge_id = ?"),
    orderByInvoiceId: db.prepare("SELECT * FROM orders WHERE invoice_id = ?"),
    orderByPaymentId: db.prepare("SELECT * FROM orders WHERE payment_id = ?"),
    ordersByUser: db.prepare(
      "SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?",
    ),
    pendingCryptoByUser: db.prepare(
      `SELECT * FROM orders
       WHERE user_id = ? AND method = 'crypto' AND status = 'pending'
       ORDER BY created_at DESC, id DESC LIMIT ?`,
    ),
    markOrderPaid: db.prepare(
      `UPDATE orders
       SET status = 'paid', paid_at = ?, updated_at = ?, telegram_payment_charge_id = ?, provider_payment_charge_id = ?
       WHERE id = ? AND status = 'pending'`,
    ),
    markCryptoOrderPaid: db.prepare(
      `UPDATE orders
       SET status = 'paid', paid_at = ?, updated_at = ?,
           payment_id = COALESCE(?, payment_id),
           invoice_id = COALESCE(?, invoice_id),
           pay_currency = COALESCE(?, pay_currency),
           actually_paid = COALESCE(?, actually_paid),
           provider_status = ?
       WHERE id = ? AND status = 'pending'`,
    ),
    attachCryptoInvoice: db.prepare(
      `UPDATE orders
       SET invoice_id = ?, payment_id = COALESCE(?, payment_id),
           price_amount = ?, price_currency = ?, updated_at = ?
       WHERE payload = ?`,
    ),
    recordCryptoUpdate: db.prepare(
      `UPDATE orders
       SET payment_id = COALESCE(?, payment_id),
           invoice_id = COALESCE(?, invoice_id),
           pay_currency = COALESCE(?, pay_currency),
           actually_paid = COALESCE(?, actually_paid),
           provider_status = COALESCE(?, provider_status),
           updated_at = ?
       WHERE id = ? AND status = 'pending'`,
    ),
    setCryptoStatus: db.prepare(
      `UPDATE orders
       SET status = ?, updated_at = ?,
           payment_id = COALESCE(?, payment_id),
           invoice_id = COALESCE(?, invoice_id),
           pay_currency = COALESCE(?, pay_currency),
           actually_paid = COALESCE(?, actually_paid),
           provider_status = COALESCE(?, provider_status)
       WHERE id = ? AND status = ?`,
    ),
    setOrderStatus: db.prepare(
      "UPDATE orders SET status = ?, updated_at = ? WHERE payload = ? AND status = 'pending'",
    ),
    expireOrders: db.prepare(
      "UPDATE orders SET status = 'expired', updated_at = ? WHERE method = 'stars' AND status = 'pending' AND expires_at <= ?",
    ),
    entitlement: db.prepare("SELECT * FROM entitlements WHERE user_id = ? AND tier = ?"),
    entitlementsByUser: db.prepare("SELECT * FROM entitlements WHERE user_id = ? ORDER BY tier"),
    upsertEntitlement: db.prepare(
      `INSERT INTO entitlements (user_id, tier, expires_at, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, tier) DO UPDATE SET
         expires_at = excluded.expires_at,
         updated_at = excluded.updated_at`,
    ),
    deleteEntitlement: db.prepare("DELETE FROM entitlements WHERE user_id = ? AND tier = ?"),
    refundByChargeId: db.prepare("SELECT * FROM refunds WHERE telegram_payment_charge_id = ?"),
    refundsByUser: db.prepare(
      "SELECT * FROM refunds WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
    ),
    insertRefund: db.prepare(
      `INSERT INTO refunds (telegram_payment_charge_id, user_id, package_id, stars, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ),
    paidTotals: db.prepare(
      "SELECT COUNT(*) AS count, COALESCE(SUM(stars), 0) AS stars FROM orders WHERE status = 'paid' AND method = 'stars'",
    ),
    refundTotals: db.prepare(
      "SELECT COUNT(*) AS count, COALESCE(SUM(stars), 0) AS stars FROM refunds",
    ),
    pendingCount: db.prepare(
      "SELECT COUNT(*) AS count FROM orders WHERE status = 'pending' AND method = 'stars'",
    ),
    paidByPackage: db.prepare(
      "SELECT package_id, COUNT(*) AS count, COALESCE(SUM(stars), 0) AS stars FROM orders WHERE status = 'paid' AND method = 'stars' GROUP BY package_id",
    ),
    refundsByPackage: db.prepare(
      "SELECT package_id, COUNT(*) AS count, COALESCE(SUM(stars), 0) AS stars FROM refunds GROUP BY package_id",
    ),
    cryptoPaidTotals: db.prepare(
      "SELECT COUNT(*) AS count, COALESCE(SUM(price_amount), 0) AS usd FROM orders WHERE status = 'paid' AND method = 'crypto'",
    ),
    cryptoPendingCount: db.prepare(
      "SELECT COUNT(*) AS count FROM orders WHERE status = 'pending' AND method = 'crypto'",
    ),
    cryptoPaidByPackage: db.prepare(
      "SELECT package_id, COUNT(*) AS count, COALESCE(SUM(price_amount), 0) AS usd FROM orders WHERE status = 'paid' AND method = 'crypto' GROUP BY package_id",
    ),
  };

  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        /* ignore rollback failure */
      }
      throw error;
    }
  }

  function createOrder({
    userId,
    chatId = null,
    packageId,
    stars,
    payload,
    method = "stars",
    ttlMs = DEFAULT_ORDER_TTL_MS,
    now = Date.now(),
  }) {
    const expiresAt = now + ttlMs;
    statements.insertOrder.run(
      Number(userId),
      chatId === null || chatId === undefined ? null : Number(chatId),
      String(packageId),
      Number(stars),
      String(payload),
      String(method),
      now,
      expiresAt,
      now,
    );
    return mapOrder(statements.orderByPayload.get(String(payload)));
  }

  function getOrderByPayload(payload) {
    return mapOrder(statements.orderByPayload.get(String(payload ?? "")));
  }

  function getOrderByChargeId(chargeId) {
    if (!chargeId) return null;
    return mapOrder(statements.orderByChargeId.get(String(chargeId)));
  }

  function getOrderByInvoiceId(invoiceId) {
    if (!invoiceId) return null;
    return mapOrder(statements.orderByInvoiceId.get(String(invoiceId)));
  }

  function getOrderByPaymentId(paymentId) {
    if (!paymentId) return null;
    return mapOrder(statements.orderByPaymentId.get(String(paymentId)));
  }

  function listOrdersByUser(userId, { limit = 10 } = {}) {
    return statements.ordersByUser.all(Number(userId), Number(limit)).map(mapOrder);
  }

  function listPendingCryptoOrdersByUser(userId, { limit = 5 } = {}) {
    return statements.pendingCryptoByUser.all(Number(userId), Number(limit)).map(mapOrder);
  }

  function markOrderPaid({
    payload,
    telegramPaymentChargeId,
    providerPaymentChargeId = null,
    now = Date.now(),
    onPaid = null,
  }) {
    const chargeId = String(telegramPaymentChargeId ?? "");
    return transaction(() => {
      const existingByCharge = chargeId ? getOrderByChargeId(chargeId) : null;
      if (existingByCharge) {
        return { ok: false, reason: "duplicate", order: existingByCharge };
      }

      const order = getOrderByPayload(payload);
      if (!order) return { ok: false, reason: "not_found", order: null };
      if (order.status !== "pending") {
        return { ok: false, reason: "invalid_status", order };
      }

      const result = statements.markOrderPaid.run(
        now,
        now,
        chargeId,
        providerPaymentChargeId === null || providerPaymentChargeId === undefined
          ? null
          : String(providerPaymentChargeId),
        order.id,
      );
      if (Number(result.changes) !== 1) {
        return { ok: false, reason: "invalid_status", order: getOrderByPayload(payload) };
      }

      const paidOrder = getOrderByPayload(payload);
      if (typeof onPaid === "function") onPaid(paidOrder);
      return { ok: true, order: paidOrder };
    });
  }

  function attachCryptoInvoice(
    payload,
    { invoiceId, paymentId = null, priceAmount = null, priceCurrency = "usd", now = Date.now() },
  ) {
    statements.attachCryptoInvoice.run(
      invoiceId === null || invoiceId === undefined ? null : String(invoiceId),
      paymentId === null || paymentId === undefined ? null : String(paymentId),
      priceAmount === null || priceAmount === undefined ? null : Number(priceAmount),
      priceCurrency === null || priceCurrency === undefined ? null : String(priceCurrency),
      now,
      String(payload ?? ""),
    );
    return getOrderByPayload(payload);
  }

  function markCryptoOrderPaid({
    payload,
    paymentId = null,
    invoiceId = null,
    payCurrency = null,
    actuallyPaid = null,
    providerStatus = "finished",
    now = Date.now(),
    onPaid = null,
  }) {
    return transaction(() => {
      const order = getOrderByPayload(payload);
      if (!order) return { ok: false, reason: "not_found", order: null };
      if (order.method !== "crypto") return { ok: false, reason: "not_crypto", order };

      if (paymentId) {
        const existing = getOrderByPaymentId(paymentId);
        if (existing && existing.id !== order.id) {
          return { ok: false, reason: "duplicate_payment", order: existing };
        }
      }

      if (order.status === "paid") {
        return { ok: false, reason: "duplicate", order };
      }
      if (order.status !== "pending") {
        return { ok: false, reason: "invalid_status", order };
      }

      const result = statements.markCryptoOrderPaid.run(
        now,
        now,
        paymentId === null || paymentId === undefined ? null : String(paymentId),
        invoiceId === null || invoiceId === undefined ? null : String(invoiceId),
        payCurrency === null || payCurrency === undefined ? null : String(payCurrency),
        actuallyPaid === null || actuallyPaid === undefined ? null : Number(actuallyPaid),
        providerStatus === null || providerStatus === undefined ? null : String(providerStatus),
        order.id,
      );
      if (Number(result.changes) !== 1) {
        return { ok: false, reason: "invalid_status", order: getOrderByPayload(payload) };
      }

      const paidOrder = getOrderByPayload(payload);
      if (typeof onPaid === "function") onPaid(paidOrder);
      return { ok: true, order: paidOrder };
    });
  }

  function recordCryptoProviderUpdate({
    payload,
    providerStatus = null,
    paymentId = null,
    invoiceId = null,
    payCurrency = null,
    actuallyPaid = null,
    now = Date.now(),
  }) {
    const order = getOrderByPayload(payload);
    if (!order) return null;
    statements.recordCryptoUpdate.run(
      paymentId === null || paymentId === undefined ? null : String(paymentId),
      invoiceId === null || invoiceId === undefined ? null : String(invoiceId),
      payCurrency === null || payCurrency === undefined ? null : String(payCurrency),
      actuallyPaid === null || actuallyPaid === undefined ? null : Number(actuallyPaid),
      providerStatus === null || providerStatus === undefined ? null : String(providerStatus),
      now,
      order.id,
    );
    return getOrderByPayload(payload);
  }

  function setCryptoOrderStatus({
    payload,
    status,
    paymentId = null,
    invoiceId = null,
    payCurrency = null,
    actuallyPaid = null,
    providerStatus = null,
    fromStatuses = ["pending"],
    now = Date.now(),
    onTransition = null,
  }) {
    if (!["cancelled", "expired", "failed", "refunded"].includes(status)) {
      throw new Error(`unsupported crypto order status: ${status}`);
    }
    return transaction(() => {
      const order = getOrderByPayload(payload);
      if (!order) return { ok: false, reason: "not_found", order: null };
      if (order.method !== "crypto") return { ok: false, reason: "not_crypto", order };
      if (order.status === status) return { ok: false, reason: "duplicate", order };
      if (!fromStatuses.includes(order.status)) {
        return { ok: false, reason: "invalid_status", order };
      }

      if (paymentId) {
        const existing = getOrderByPaymentId(paymentId);
        if (existing && existing.id !== order.id) {
          return { ok: false, reason: "duplicate_payment", order: existing };
        }
      }

      const result = statements.setCryptoStatus.run(
        status,
        now,
        paymentId === null || paymentId === undefined ? null : String(paymentId),
        invoiceId === null || invoiceId === undefined ? null : String(invoiceId),
        payCurrency === null || payCurrency === undefined ? null : String(payCurrency),
        actuallyPaid === null || actuallyPaid === undefined ? null : Number(actuallyPaid),
        providerStatus === null || providerStatus === undefined ? null : String(providerStatus),
        order.id,
        order.status,
      );
      if (Number(result.changes) !== 1) {
        return { ok: false, reason: "invalid_status", order: getOrderByPayload(payload) };
      }

      const updated = getOrderByPayload(payload);
      if (typeof onTransition === "function") onTransition(updated, order);
      return { ok: true, order: updated };
    });
  }

  function setOrderStatus(payload, status, { onlyPending = true, now = Date.now() } = {}) {
    if (!["cancelled", "expired"].includes(status)) {
      throw new Error(`unsupported order status: ${status}`);
    }
    if (onlyPending) {
      return (
        Number(statements.setOrderStatus.run(status, now, String(payload ?? "")).changes) > 0
      );
    }
    db.prepare("UPDATE orders SET status = ?, updated_at = ? WHERE payload = ?").run(
      status,
      now,
      String(payload ?? ""),
    );
    return true;
  }

  function expirePendingOrders(now = Date.now()) {
    return Number(statements.expireOrders.run(now, now).changes);
  }

  function getEntitlement(userId, tier) {
    return mapEntitlement(statements.entitlement.get(Number(userId), String(tier)));
  }

  function listEntitlements(userId) {
    return statements.entitlementsByUser.all(Number(userId)).map(mapEntitlement);
  }

  function grantEntitlement(userId, tier, { expiresAt = null, now = Date.now() } = {}) {
    statements.upsertEntitlement.run(
      Number(userId),
      String(tier),
      expiresAt === null || expiresAt === undefined ? null : Number(expiresAt),
      now,
    );
    return getEntitlement(userId, tier);
  }

  function extendEntitlement(userId, tier, days, now = Date.now()) {
    const existing = getEntitlement(userId, tier);
    if (existing && existing.expiresAt === null) return existing;
    const base = Math.max(now, existing?.expiresAt ?? 0);
    const expiresAt = base + Number(days) * DAY_MS;
    return grantEntitlement(userId, tier, { expiresAt, now });
  }

  function shortenEntitlement(userId, tier, days, now = Date.now()) {
    const existing = getEntitlement(userId, tier);
    if (!existing) return null;
    if (existing.expiresAt === null) {
      return grantEntitlement(userId, tier, { expiresAt: null, now });
    }
    const expiresAt = existing.expiresAt - Number(days) * DAY_MS;
    if (expiresAt <= now) {
      revokeEntitlement(userId, tier);
      return null;
    }
    return grantEntitlement(userId, tier, { expiresAt, now });
  }

  function revokeEntitlement(userId, tier) {
    return Number(statements.deleteEntitlement.run(Number(userId), String(tier)).changes) > 0;
  }

  function getUserStatus(userId, now = Date.now()) {
    const id = Number(userId);
    const entitlements = listEntitlements(id);
    const supporter = entitlements.find((entry) => entry.tier === "supporter") ?? null;
    const premium = entitlements.find((entry) => entry.tier === "premium") ?? null;
    const purchases = listOrdersByUser(id, { limit: 10 }).filter((order) => order.status === "paid");
    return {
      userId: id,
      supporter: supporter
        ? {
            active: supporter.expiresAt === null || supporter.expiresAt > now,
            permanent: supporter.expiresAt === null,
            updatedAt: supporter.updatedAt,
          }
        : null,
      premium: premium
        ? {
            active: premium.expiresAt === null || premium.expiresAt > now,
            expiresAt: premium.expiresAt,
            updatedAt: premium.updatedAt,
          }
        : null,
      purchases,
      refunds: statements.refundsByUser.all(id, 10).map(mapRefund),
    };
  }

  function getRefund(chargeId) {
    if (!chargeId) return null;
    return mapRefund(statements.refundByChargeId.get(String(chargeId)));
  }

  function recordRefund({
    telegramPaymentChargeId,
    userId,
    packageId,
    stars,
    now = Date.now(),
  }) {
    statements.insertRefund.run(
      String(telegramPaymentChargeId),
      Number(userId),
      String(packageId),
      Number(stars),
      now,
    );
    return getRefund(telegramPaymentChargeId);
  }

  function listRefunds({ limit = 50 } = {}) {
    return db
      .prepare("SELECT * FROM refunds ORDER BY created_at DESC LIMIT ?")
      .all(Number(limit))
      .map(mapRefund);
  }

  function getStats() {
    const paid = statements.paidTotals.get();
    const refunds = statements.refundTotals.get();
    const pending = statements.pendingCount.get();
    const byPackage = {};
    const ensure = (packageId) => {
      const id = String(packageId);
      if (!byPackage[id]) {
        byPackage[id] = { count: 0, stars: 0, refundCount: 0, refundStars: 0 };
      }
      return byPackage[id];
    };
    for (const row of statements.paidByPackage.all()) {
      const entry = ensure(row.package_id);
      entry.count = Number(row.count);
      entry.stars = Number(row.stars);
    }
    for (const row of statements.refundsByPackage.all()) {
      const entry = ensure(row.package_id);
      entry.refundCount = Number(row.count);
      entry.refundStars = Number(row.stars);
    }

    const cryptoPaid = statements.cryptoPaidTotals.get();
    const cryptoPending = statements.cryptoPendingCount.get();
    const cryptoByPackage = {};
    for (const row of statements.cryptoPaidByPackage.all()) {
      cryptoByPackage[String(row.package_id)] = {
        count: Number(row.count),
        usd: Number(row.usd),
      };
    }

    return {
      paidCount: Number(paid.count),
      totalStars: Number(paid.stars),
      refundCount: Number(refunds.count),
      refundStars: Number(refunds.stars),
      pendingCount: Number(pending.count),
      byPackage,
      crypto: {
        paidCount: Number(cryptoPaid.count),
        totalUsd: Number(cryptoPaid.usd),
        pendingCount: Number(cryptoPending.count),
        byPackage: cryptoByPackage,
      },
    };
  }

  function close() {
    try {
      db.close();
    } catch {
      /* already closed */
    }
  }

  return {
    path: dbPath,
    db,
    close,
    transaction,
    createOrder,
    getOrderByPayload,
    getOrderByChargeId,
    getOrderByInvoiceId,
    getOrderByPaymentId,
    listOrdersByUser,
    listPendingCryptoOrdersByUser,
    markOrderPaid,
    markCryptoOrderPaid,
    attachCryptoInvoice,
    recordCryptoProviderUpdate,
    setCryptoOrderStatus,
    setOrderStatus,
    expirePendingOrders,
    getEntitlement,
    listEntitlements,
    grantEntitlement,
    extendEntitlement,
    shortenEntitlement,
    revokeEntitlement,
    getUserStatus,
    getRefund,
    recordRefund,
    listRefunds,
    getStats,
  };
}
