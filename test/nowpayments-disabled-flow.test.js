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
process.env.NOWPAYMENTS_API_KEY = "";
process.env.NOWPAYMENTS_IPN_SECRET = "";

const tmpDir = mkdtempSync(join(tmpdir(), "coswaifus-np-disabled-"));
process.env.PAYMENTS_DB_PATH = join(tmpDir, "payments.db");
process.on("exit", () => rmSync(tmpDir, { recursive: true, force: true }));

const { bot, ageVerified, ledger } = await import("../src/app.js");

const calls = [];
const Api = bot.api.constructor;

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

await bot.init();

let updateId = 9000;

function callback(data) {
  return {
    update_id: updateId++,
    callback_query: {
      id: String(updateId),
      chat_instance: "test",
      from: { id: 42, is_bot: false, first_name: "Test" },
      data,
      message: {
        message_id: 1,
        date: 0,
        chat: { id: 42, type: "private" },
        text: "old",
      },
    },
  };
}

test("crypto checkout shows a friendly message when NOWPayments is not configured", async () => {
  ageVerified.clear();
  ageVerified.add(42);
  const requests = [];
  global.fetch = async (url, init) => {
    requests.push({ url: String(url), init });
    if (String(url).endsWith("/api/catalog")) {
      return { ok: true, json: async () => ({ works: [], collections: [], creators: [] }) };
    }
    throw new Error(`unexpected fetch ${url}`);
  };

  calls.length = 0;
  await bot.handleUpdate(callback("paycrypto:premium_30"));
  const reply = calls.find((call) => call.kind === "sendMessage");
  assert.ok(reply);
  assert.match(reply.text, /Crypto payments are not available right now/);
  assert.match(reply.text, /Telegram Stars/);
  assert.equal(requests.some((entry) => entry.url.includes("nowpayments")), false);
  assert.equal(ledger.listOrdersByUser(42).length, 0);
});
