import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_ORDER_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_DB_PATH = "data/payments.db";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS orders (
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
CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders(user_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);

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

function mapOrder(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    chatId: row.chat_id === null || row.chat_id === undefined ? null : Number(row.chat_id),
    packageId: row.package_id,
    stars: Number(row.stars),
    payload: row.payload,
    status: row.status,
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at),
    paidAt: row.paid_at === null || row.paid_at === undefined ? null : Number(row.paid_at),
    telegramPaymentChargeId: row.telegram_payment_charge_id ?? null,
    providerPaymentChargeId: row.provider_payment_charge_id ?? null,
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
  db.exec(SCHEMA);

  const statements = {
    insertOrder: db.prepare(
      `INSERT INTO orders (user_id, chat_id, package_id, stars, payload, status, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
    ),
    orderByPayload: db.prepare("SELECT * FROM orders WHERE payload = ?"),
    orderByChargeId: db.prepare("SELECT * FROM orders WHERE telegram_payment_charge_id = ?"),
    ordersByUser: db.prepare(
      "SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?",
    ),
    markOrderPaid: db.prepare(
      `UPDATE orders
       SET status = 'paid', paid_at = ?, telegram_payment_charge_id = ?, provider_payment_charge_id = ?
       WHERE id = ? AND status = 'pending'`,
    ),
    setOrderStatus: db.prepare(
      "UPDATE orders SET status = ? WHERE payload = ? AND status = 'pending'",
    ),
    expireOrders: db.prepare(
      "UPDATE orders SET status = 'expired' WHERE status = 'pending' AND expires_at <= ?",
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
      "SELECT COUNT(*) AS count, COALESCE(SUM(stars), 0) AS stars FROM orders WHERE status = 'paid'",
    ),
    refundTotals: db.prepare(
      "SELECT COUNT(*) AS count, COALESCE(SUM(stars), 0) AS stars FROM refunds",
    ),
    pendingCount: db.prepare("SELECT COUNT(*) AS count FROM orders WHERE status = 'pending'"),
    paidByPackage: db.prepare(
      "SELECT package_id, COUNT(*) AS count, COALESCE(SUM(stars), 0) AS stars FROM orders WHERE status = 'paid' GROUP BY package_id",
    ),
    refundsByPackage: db.prepare(
      "SELECT package_id, COUNT(*) AS count, COALESCE(SUM(stars), 0) AS stars FROM refunds GROUP BY package_id",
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
      now,
      expiresAt,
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

  function listOrdersByUser(userId, { limit = 10 } = {}) {
    return statements.ordersByUser.all(Number(userId), Number(limit)).map(mapOrder);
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

  function setOrderStatus(payload, status, { onlyPending = true } = {}) {
    if (!["cancelled", "expired"].includes(status)) {
      throw new Error(`unsupported order status: ${status}`);
    }
    if (onlyPending) {
      return Number(statements.setOrderStatus.run(status, String(payload ?? "")).changes) > 0;
    }
    db.prepare("UPDATE orders SET status = ? WHERE payload = ?").run(status, String(payload ?? ""));
    return true;
  }

  function expirePendingOrders(now = Date.now()) {
    return Number(statements.expireOrders.run(now).changes);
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
    return {
      paidCount: Number(paid.count),
      totalStars: Number(paid.stars),
      refundCount: Number(refunds.count),
      refundStars: Number(refunds.stars),
      pendingCount: Number(pending.count),
      byPackage,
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
    listOrdersByUser,
    markOrderPaid,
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
