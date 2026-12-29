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

const tmpDir = mkdtempSync(join(tmpdir(), "coswaifus-flow-"));
process.env.PAYMENTS_DB_PATH = join(tmpDir, "payments.db");
process.on("exit", () => rmSync(tmpDir, { recursive: true, force: true }));

const { bot, ageVerified, sessions, ledger } = await import("../src/app.js");

const calls = [];
const Api = bot.api.constructor;
const USER = 42;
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

let updateId = 5000;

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

function preCheckoutQuery(payload, { userId = USER, amount = 75, currency = "XTR" } = {}) {
  return {
    update_id: updateId++,
    pre_checkout_query: {
      id: String(updateId),
      from: fromUser(userId),
      currency,
      total_amount: amount,
      invoice_payload: payload,
    },
  };
}

function successfulPayment(payment, userId = USER) {
  return {
    update_id: updateId++,
    message: {
      message_id: updateId,
      date: 0,
      chat: { id: userId, type: "private" },
      from: fromUser(userId),
      successful_payment: payment,
    },
  };
}

async function run(update) {
  calls.length = 0;
  await bot.handleUpdate(update);
  return calls;
}

test("premium is age gated and the menu opens the store", async () => {
  ageVerified.clear();
  sessions.clear();

  let result = await run(command("/premium"));
  assert.match(result[0].text, /adults 18\+/);
  assert.equal(result[0].extra.reply_markup.inline_keyboard[0][0].callback_data, "age:ok");

  await run(callback("age:ok"));
  result = await run(command("/premium"));
  assert.match(result[0].text, /Coswaifus Premium/);
  const callbacks = result[0].extra.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
  assert.ok(callbacks.includes("pay:premium_30"));
  assert.ok(callbacks.includes("pay:supporter"));

  const alias = await run(command("/store"));
  assert.match(alias[0].text, /Coswaifus Premium/);

  const menu = await run(callback("act:store"));
  assert.equal(menu.at(-1).kind, "editMessageText");
  assert.match(menu.at(-1).text, /Coswaifus Premium/);
});

test("pay callback sends an XTR invoice and pre-checkout validates it", async () => {
  ageVerified.add(USER);

  const result = await run(callback("pay:premium_30"));
  assert.equal(result[0].kind, "answerCallbackQuery");
  const invoice = result.find((call) => call.kind === "sendInvoice");
  assert.ok(invoice, "sendInvoice was not called");
  assert.equal(invoice.chatId, USER);
  assert.equal(invoice.currency, "XTR");
  assert.deepEqual(invoice.prices, [{ label: "💎 Premium 30 days", amount: 75 }]);
  assert.equal(invoice.other.start_parameter, "buy-premium_30");
  assert.equal("provider_token" in (invoice.other ?? {}), false);

  let answer = await run(preCheckoutQuery(invoice.payload));
  assert.equal(answer[0].kind, "answerPreCheckoutQuery");
  assert.equal(answer[0].ok, true);
  assert.equal(ledger.getEntitlement(USER, "premium"), null, "pre-checkout must not grant access");

  answer = await run(preCheckoutQuery(invoice.payload, { amount: 1 }));
  assert.equal(answer[0].ok, false);
  assert.match(answer[0].other.error_message, /price/);

  answer = await run(preCheckoutQuery(invoice.payload, { currency: "USD" }));
  assert.equal(answer[0].ok, false);

  answer = await run(preCheckoutQuery(invoice.payload, { userId: 99 }));
  assert.equal(answer[0].ok, false);
  assert.match(answer[0].other.error_message, /another account/);

  answer = await run(preCheckoutQuery("unknown-payload"));
  assert.equal(answer[0].ok, false);
  assert.match(answer[0].other.error_message, /no longer valid/);
});

test("successful_payment activates premium, is idempotent and /status shows it", async () => {
  ageVerified.add(USER);
  const invoiceCall = (await run(callback("pay:premium_30"))).find((c) => c.kind === "sendInvoice");
  const payment = {
    currency: "XTR",
    total_amount: 75,
    invoice_payload: invoiceCall.payload,
    telegram_payment_charge_id: "tg_charge_flow_1",
    provider_payment_charge_id: "prov_flow_1",
  };

  let result = await run(successfulPayment(payment));
  assert.match(result[0].text, /Payment received/);
  assert.match(result[0].text, /tg_charge_flow_1/);
  assert.ok(ledger.getEntitlement(USER, "premium"));

  const expires = ledger.getEntitlement(USER, "premium").expiresAt;
  result = await run(successfulPayment(payment));
  assert.match(result[0].text, /already recorded/);
  assert.equal(ledger.getEntitlement(USER, "premium").expiresAt, expires);
  assert.equal(ledger.getStats().paidCount, 1);

  const status = await run(command("/status"));
  assert.match(status[0].text, /Premium/);
  assert.match(status[0].text, /premium_30/);
  const alias = await run(command("/mystatus"));
  assert.match(alias[0].text, /Your status/);
});

test("terms and paysupport explain refunds without inventing a handle", async () => {
  const terms = await run(command("/terms"));
  assert.match(terms[0].text, /Digital goods/);
  assert.match(terms[0].text, /Telegram support/);
  assert.match(terms[0].text, /\/paysupport/);

  const support = await run(command("/paysupport"));
  assert.match(support[0].text, /contact the bot owner/i);
  assert.doesNotMatch(support[0].text, /@\w+/);

  const alias = await run(command("/support"));
  assert.match(alias[0].text, /Payment support/);
});

test("admin commands reject non-admins and /refund revokes access", async () => {
  ageVerified.add(USER);

  let result = await run(command("/paystats", USER));
  assert.match(result[0].text, /owner only/);
  assert.equal(result.some((c) => c.kind === "refundStarPayment"), false);

  result = await run(command("/refund tg_charge_flow_1", USER));
  assert.match(result[0].text, /owner only/);
  assert.ok(ledger.getEntitlement(USER, "premium"));

  const stats = await run(command("/paystats", ADMIN));
  assert.match(stats[0].text, /Paid transactions: <b>1<\/b>/);
  assert.match(stats[0].text, /75/);

  result = await run(command("/refund", ADMIN));
  assert.match(result[0].text, /charge id/i);

  result = await run(command("/refund missing_charge", ADMIN));
  assert.match(result[0].text, /No paid order/);

  result = await run(command("/refund tg_charge_flow_1", ADMIN));
  const refundCall = result.find((c) => c.kind === "refundStarPayment");
  assert.ok(refundCall);
  assert.equal(refundCall.userId, USER);
  assert.equal(refundCall.chargeId, "tg_charge_flow_1");
  assert.equal(ledger.getEntitlement(USER, "premium"), null);
  assert.equal(ledger.getStats().refundCount, 1);
  assert.ok(result.some((c) => c.kind === "sendMessage" && c.chatId === USER));

  result = await run(command("/refund tg_charge_flow_1", ADMIN));
  assert.match(result[0].text, /already recorded/);
  assert.equal(result.some((c) => c.kind === "refundStarPayment"), false);
  assert.equal(ledger.getStats().refundCount, 1);
});

test("refund reports Telegram API errors clearly without touching the ledger", async () => {
  ageVerified.add(USER);
  const invoiceCall = (await run(callback("pay:supporter"))).find((c) => c.kind === "sendInvoice");
  await run(
    successfulPayment({
      currency: "XTR",
      total_amount: 25,
      invoice_payload: invoiceCall.payload,
      telegram_payment_charge_id: "tg_charge_flow_2",
    }),
  );
  assert.ok(ledger.getEntitlement(USER, "supporter"));

  const original = Api.prototype.refundStarPayment;
  Api.prototype.refundStarPayment = async () => {
    const error = new Error("Bad Request: CHARGE_NOT_FOUND");
    error.description = "Bad Request: CHARGE_NOT_FOUND";
    throw error;
  };
  try {
    const refundsBefore = ledger.getStats().refundCount;
    const result = await run(command("/refund tg_charge_flow_2", ADMIN));
    assert.match(result[0].text, /refused the refund/);
    assert.match(result[0].text, /CHARGE_NOT_FOUND/);
    assert.ok(ledger.getEntitlement(USER, "supporter"));
    assert.equal(ledger.getStats().refundCount, refundsBefore);
  } finally {
    Api.prototype.refundStarPayment = original;
  }
});
