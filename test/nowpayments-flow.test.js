import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TELEGRAM_BOT_TOKEN ??= "123:abc";
process.env.COSWAIFUS_API_BASE ??= "http://127.0.0.1:5173";
process.env.COSWAIFUS_PUBLIC_URL ??= "https://example.test";
process.env.CATALOG_TTL_MS ??= "0";
process.env.ADMIN_TELEGRAM_IDS = "7181808530";
process.env.SUPPORT_USERNAME = "";
process.env.NOWPAYMENTS_API_KEY = "flow-test-api-key";
process.env.NOWPAYMENTS_IPN_SECRET = "flow-test-ipn-secret";
process.env.NOWPAYMENTS_API_BASE = "https://np.example.test/v1";
process.env.NOWPAYMENTS_IPN_URL = "https://bot.example.test/nowpayments/ipn";
process.env.NOWPAYMENTS_PRICE_PREMIUM_30 = "5.00";
process.env.NOWPAYMENTS_PRICE_PREMIUM_60 = "9.00";

const tmpDir = mkdtempSync(join(tmpdir(), "coswaifus-np-flow-"));
process.env.PAYMENTS_DB_PATH = join(tmpDir, "payments.db");
process.on("exit", () => rmSync(tmpDir, { recursive: true, force: true }));

const { bot, ageVerified, sessions, ledger } = await import("../src/app.js");
const { applyNowPaymentsUpdate } = await import("../src/nowpayments.js");

const calls = [];
const Api = bot.api.constructor;
const USER = 42;
const USER2 = 43;
const ADMIN = 7181808530;

Api.prototype.getMe = async () => ({
  id: 9148399425,
  is_bot: true,
  username: "coasw12bot",
  first_name: "Coswaifus",
});
Api.prototype.sendMessage = async (chatId, text, extra) => {
  calls.push({ kind: "sendMessage", chatId, text, extra });
  return { message_id: calls.length, chat: { id: chatId } };
};
Api.prototype.editMessageText = async (chatId, messageId, text, extra) => {
  calls.push({ kind: "editMessageText", chatId, messageId, text, extra });
  return { message_id: messageId, chat: { id: chatId } };
};
Api.prototype.answerCallbackQuery = async (callbackQueryId, extra) => {
  calls.push({ kind: "answerCallbackQuery", callbackQueryId, extra });
  return true;
};
Api.prototype.sendInvoice = async (chatId, title, description, payload, currency, prices, other) => {
  calls.push({ kind: "sendInvoice", chatId, title, description, payload, currency, prices, other });
  return { message_id: calls.length };
};
Api.prototype.answerPreCheckoutQuery = async (id, ok, other) => {
  calls.push({ kind: "answerPreCheckoutQuery", id, ok, other });
  return true;
};
Api.prototype.refundStarPayment = async (userId, chargeId) => {
  calls.push({ kind: "refundStarPayment", userId, chargeId });
  return true;
};

await bot.init();

let updateId = 7000;

function fromUser(userId) {
  return { id: userId, is_bot: false, first_name: "Test" };
}

function command(text, userId = USER) {
  return {
    update_id: updateId++,
    message: {
      message_id: updateId,
      date: 0,
      chat: { id: userId, type: "private" },
      from: fromUser(userId),
      text,
      entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }],
    },
  };
}

function callback(data, userId = USER) {
  return {
    update_id: updateId++,
    callback_query: {
      id: String(updateId),
      chat_instance: "test",
      from: fromUser(userId),
      data,
      message: {
        message_id: 1,
        date: 0,
        chat: { id: userId, type: "private" },
        text: "old",
      },
    },
  };
}

async function run(update) {
  calls.length = 0;
  await bot.handleUpdate(update);
  return calls;
}

const catalog = {
  works: [],
  collections: [],
  creators: [],
  popularTags: [],
  trending: [],
};

function mockFetch(nowPaymentsHandler) {
  global.fetch = async (url, init) => {
    if (String(url).endsWith("/api/catalog")) {
      return { ok: true, json: async () => catalog };
    }
    return nowPaymentsHandler(String(url), init);
  };
}

test("premium store keeps Stars packages and adds the two crypto Premium packages", async () => {
  ageVerified.clear();
  sessions.clear();
  mockFetch(async (url) => {
    throw new Error(`unexpected nowpayments fetch ${url}`);
  });

  await run(callback("age:ok"));

  let result = await run(command("/premium"));
  assert.match(result[0].text, /Coswaifus Premium/);
  assert.match(result[0].text, /Telegram Stars/);
  assert.match(result[0].text, /Crypto via NOWPayments/);
  assert.match(result[0].text, /Premium 1 month \(30 days\)/);
  assert.match(result[0].text, /Premium 2 months \(60 days\)/);
  assert.match(result[0].text, /\$5\.00/);
  assert.match(result[0].text, /\$9\.00/);
  let buttons = result[0].extra.reply_markup.inline_keyboard.flat();
  for (const id of ["supporter", "premium_30", "premium_90"]) {
    assert.ok(buttons.some((button) => button.callback_data === `pay:${id}`));
  }
  for (const id of ["premium_30", "premium_60"]) {
    assert.ok(buttons.some((button) => button.callback_data === `paycrypto:${id}`));
  }
  assert.equal(buttons.some((button) => button.callback_data === "paycrypto:supporter"), false);
  assert.equal(buttons.some((button) => button.callback_data === "paycrypto:premium_90"), false);
  assert.ok(buttons.some((button) => /Pay with crypto \(NOWPayments\)/.test(button.text)));

  const alias = await run(command("/store"));
  assert.match(alias[0].text, /Coswaifus Premium/);
  assert.ok(
    alias[0].extra.reply_markup.inline_keyboard
      .flat()
      .some((button) => button.callback_data === "paycrypto:premium_30"),
  );
  assert.ok(
    alias[0].extra.reply_markup.inline_keyboard
      .flat()
      .some((button) => button.callback_data === "paycrypto:premium_60"),
  );
});

test("crypto checkout callback replies with hosted invoice URL button", async () => {
  ageVerified.add(USER);
  const requests = [];
  mockFetch(async (url, init) => {
    requests.push({ url, init });
    if (url === "https://np.example.test/v1/invoice") {
      return {
        ok: true,
        status: 201,
        json: async () => ({
          id: "inv_flow_1",
          invoice_url: "https://nowpayments.io/payment/?iid=inv_flow_1",
        }),
      };
    }
    throw new Error(`unexpected url ${url}`);
  });

  const result = await run(callback("paycrypto:premium_30"));
  assert.equal(result[0].kind, "answerCallbackQuery");
  const reply = result.find((call) => call.kind === "sendMessage");
  assert.ok(reply);
  assert.match(reply.text, /Crypto payment/);
  assert.match(reply.text, /\$5\.00/);
  const orderButton = reply.extra.reply_markup.inline_keyboard[0][0];
  assert.equal(orderButton.text, "Pay with crypto ↗");
  assert.equal(orderButton.url, "https://nowpayments.io/payment/?iid=inv_flow_1");

  const [stored] = ledger.listPendingCryptoOrdersByUser(USER);
  assert.ok(stored);
  assert.equal(stored.method, "crypto");
  assert.equal(stored.status, "pending");
  assert.equal(stored.invoiceId, "inv_flow_1");
  assert.equal(stored.priceAmount, 5);
  assert.match(reply.text, new RegExp(stored.payload));

  assert.equal(requests.length, 1);
  assert.equal(requests[0].init.headers["x-api-key"], "flow-test-api-key");
  const body = JSON.parse(requests[0].init.body);
  assert.equal(body.order_id, stored.payload);
  assert.equal(body.price_amount, 5);
  assert.equal(body.price_currency, "usd");
});

test("finished crypto IPN activates entitlement and admin views separate crypto stats", async () => {
  ageVerified.add(USER);
  const [order] = ledger.listPendingCryptoOrdersByUser(USER);
  assert.ok(order);
  const now = Date.now();
  const result = applyNowPaymentsUpdate({
    ledger,
    payload: {
      payment_id: 8080,
      payment_status: "finished",
      invoice_id: "inv_flow_1",
      order_id: order.payload,
      pay_currency: "usdt",
      actually_paid: 5.01,
    },
    now,
  });
  assert.equal(result.paid, true);
  assert.ok(ledger.getEntitlement(USER, "premium"));

  const status = await run(command("/status"));
  assert.match(status[0].text, /Premium/);
  assert.match(status[0].text, /crypto/);
  assert.match(status[0].text, /premium_30/);

  const stats = await run(command("/paystats", ADMIN));
  assert.match(stats[0].text, /Paid transactions: <b>0<\/b>/);
  assert.match(stats[0].text, /Crypto \(NOWPayments\)/);
  assert.match(stats[0].text, /Paid crypto orders: <b>1<\/b>/);
  assert.match(stats[0].text, /\$5\.00/);

  const refund = await run(command("/refund 8080", ADMIN));
  assert.match(refund[0].text, /NOWPayments dashboard/);
  assert.equal(refund.some((call) => call.kind === "refundStarPayment"), false);
});

test("/status reconciles a pending crypto order when the IPN was missed", async () => {
  ageVerified.add(USER2);
  const requests = [];
  mockFetch(async (url, init) => {
    requests.push({ url, init });
    if (url === "https://np.example.test/v1/invoice") {
      return {
        ok: true,
        status: 201,
        json: async () => ({
          id: "inv_flow_2",
          invoice_url: "https://nowpayments.io/payment/?iid=inv_flow_2",
        }),
      };
    }
    if (url === "https://np.example.test/v1/invoice/inv_flow_2") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: "inv_flow_2",
          payment_id: 9090,
          payment_status: "finished",
          invoice_id: "inv_flow_2",
          order_id: ledger.listPendingCryptoOrdersByUser(USER2)[0].payload,
          pay_currency: "btc",
          actually_paid: 0.0002,
        }),
      };
    }
    throw new Error(`unexpected url ${url}`);
  });

  await run(callback("paycrypto:premium_60", USER2));
  const [pending] = ledger.listPendingCryptoOrdersByUser(USER2);
  assert.ok(pending);
  assert.equal(pending.packageId, "premium_60");
  assert.equal(pending.priceAmount, 9);
  requests.length = 0;

  const statusStartedAt = Date.now();
  const status = await run(command("/status", USER2));
  assert.ok(requests.some((entry) => entry.url.endsWith("/invoice/inv_flow_2")));
  assert.equal(
    requests.find((entry) => entry.url.endsWith("/invoice/inv_flow_2")).init.headers["x-api-key"],
    "flow-test-api-key",
  );
  assert.equal(ledger.getOrderByPayload(pending.payload).status, "paid");
  assert.equal(ledger.getOrderByPayload(pending.payload).paymentId, "9090");
  assert.equal(ledger.getEntitlement(USER2, "supporter"), null);
  const premium = ledger.getEntitlement(USER2, "premium");
  assert.ok(premium);
  assert.ok(premium.expiresAt >= statusStartedAt + 60 * 24 * 60 * 60 * 1000 - 1000);
  assert.match(status[0].text, /Premium/);
  assert.ok(status.some((call) => call.kind === "sendMessage" && /Payment received/.test(call.text)));
});
