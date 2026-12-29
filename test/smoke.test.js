import test from "node:test";
import assert from "node:assert/strict";

process.env.TELEGRAM_BOT_TOKEN ??= "123:abc";
process.env.COSWAIFUS_API_BASE ??= "http://127.0.0.1:5173";
process.env.COSWAIFUS_PUBLIC_URL ??= "https://example.test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.CATALOG_TTL_MS ??= "0";
const tmpDir = mkdtempSync(join(tmpdir(), "coswaifus-smoke-"));
process.env.PAYMENTS_DB_PATH = join(tmpDir, "payments.db");
process.on("exit", () => rmSync(tmpDir, { recursive: true, force: true }));

const { bot, ageVerified, sessions } = await import("../src/app.js");

const catalog = {
  works: [
    {
      id: "aura-dawn",
      title: "Aura Dawn",
      creator: "Nina Vale",
      character: "Luna",
      tags: ["sunrise", "fantasy"],
      collectionSlug: "lunar-ords",
      views: 10,
      updatedAt: "2026-12-20T00:00:00Z",
      cover: "/media/aura.jpg",
    },
    {
      id: "crimson-ride",
      title: "Crimson Ride",
      creator: "Marco Reyes",
      character: "Sable",
      tags: ["night"],
      collectionSlug: "crimson-garden",
      views: 99,
      updatedAt: "2026-12-10T00:00:00Z",
      cover: "/media/crimson.jpg",
    },
    {
      id: "moonlit-queue",
      title: "Moonlit Queue",
      creator: "Ari Tan",
      character: "Mira",
      tags: ["urban"],
      collectionSlug: "lunar-ords",
      views: 5,
      updatedAt: "2026-12-01T00:00:00Z",
      cover: null,
    },
  ],
  collections: [
    { slug: "lunar-ords", title: "Lunar Ords" },
    { slug: "crimson-garden", title: "Crimson Garden" },
  ],
  creators: [
    { slug: "nina-vale", name: "Nina Vale", works: 1, views: 10 },
    { slug: "marco-reyes", name: "Marco Reyes", works: 1, views: 99 },
  ],
  popularTags: ["sunrise", "night"],
  trending: [],
};

const calls = [];
const Api = bot.api.constructor;

Api.prototype.getMe = async () => ({
  id: 9148399425,
  is_bot: true,
  username: "coasw12bot",
  first_name: "Coswaifus",
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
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
Api.prototype.sendPhoto = async (chatId, photo, extra) => {
  calls.push({ kind: "sendPhoto", chatId, photo, extra });
  return { message_id: calls.length };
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

function message(text, messageId = 1) {
  return {
    update_id: calls.length + 1000,
    message: {
      message_id: messageId,
      date: 0,
      chat: { id: 42, type: "private" },
      from: { id: 42, is_bot: false, first_name: "Test" },
      text,
      entities: text.startsWith("/")
        ? [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }]
        : [],
    },
  };
}

function callback(data, messageId = 1) {
  return {
    update_id: calls.length + 2000,
    callback_query: {
      id: String(calls.length + 3000),
      chat_instance: "test",
      from: { id: 42, is_bot: false, first_name: "Test" },
      data,
      message: {
        message_id: messageId,
        date: 0,
        chat: { id: 42, type: "private" },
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

test("bot gates on 18+, searches, opens a work and previews it", async () => {
  ageVerified.clear();
  sessions.clear();
  global.fetch = async (url) => {
    if (String(url).endsWith("/api/catalog")) {
      return { ok: true, json: async () => catalog };
    }
    throw new Error(`unexpected fetch ${url}`);
  };

  let result = await run(message("hello"));
  assert.match(result[0].text, /adults 18+/);

  result = await run(message("/start"));
  assert.match(result[0].text, /Welcome to <b>Coswaifus<\/b>/);
  assert.equal(result[0].extra.reply_markup.inline_keyboard[0][0].callback_data, "age:ok");

  result = await run(callback("age:ok", 1));
  assert.equal(result.at(-1).kind, "editMessageText");
  assert.match(result.at(-1).text, /Coswaifus Assistant/);

  result = await run(message("/search aura"));
  assert.match(result[0].text, /Results for/);
  assert.equal(result[0].extra.reply_markup.inline_keyboard[0][0].callback_data, "w:aura-dawn");

  result = await run(callback("w:aura-dawn", 2));
  assert.match(result.at(-1).text, /https:\/\/example\.test\/collection\/aura-dawn/);
  assert.equal(result.at(-1).extra.reply_markup.inline_keyboard[0][0].callback_data, "i:aura-dawn");

  result = await run(callback("i:aura-dawn", 3));
  assert.equal(result.at(-1).kind, "sendPhoto");
  assert.equal(result.at(-1).photo, "https://example.test/media/aura.jpg");
});

test("bot handles latest, popular and random", async () => {
  ageVerified.clear();
  sessions.clear();
  global.fetch = async (url) => {
    if (String(url).endsWith("/api/catalog")) {
      return { ok: true, json: async () => catalog };
    }
    throw new Error(`unexpected fetch ${url}`);
  };

  await run(message("/start"));
  await run(callback("age:ok", 1));

  let result = await run(message("/latest"));
  assert.match(result[0].text, /<b>Latest<\/b>/);

  result = await run(message("/popular"));
  assert.match(result[0].text, /<b>Popular<\/b>/);

  result = await run(message("/random"));
  assert.match(result.at(-1).text, /Creator:/);
});

test("bot reports an empty catalog", async () => {
  ageVerified.clear();
  sessions.clear();
  global.fetch = async (url) => {
    if (String(url).endsWith("/api/catalog")) {
      return { ok: true, json: async () => ({ works: [], collections: [], trending: [] }) };
    }
    throw new Error(`unexpected fetch ${url}`);
  };

  await run(message("/start"));
  await run(callback("age:ok", 1));

  const result = await run(message("/search anything"));
  assert.match(result[0].text, /empty right now/);
  assert.ok(
    result[0].extra.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === "act:refresh"),
  );
});

test("menu offers choices for trending, collections, tags, creators and more", async () => {
  ageVerified.clear();
  sessions.clear();
  global.fetch = async (url) => {
    if (String(url).endsWith("/api/catalog")) {
      return { ok: true, json: async () => catalog };
    }
    throw new Error(`unexpected fetch ${url}`);
  };

  await run(message("/start"));
  const menu = await run(callback("age:ok", 1));
  const menuCallbacks = menu.at(-1).extra.reply_markup.inline_keyboard
    .flat()
    .map((button) => button.callback_data);
  for (const expected of [
    "act:trending",
    "act:latest",
    "act:popular",
    "act:random",
    "act:collections",
    "act:tags",
    "act:creators",
    "act:search",
    "act:help",
  ]) {
    assert.ok(menuCallbacks.includes(expected), `menu is missing ${expected}`);
  }

  const trending = await run(message("/trending"));
  assert.match(trending[0].text, /<b>Trending<\/b>/);

  const collections = await run(callback("act:collections", 1));
  assert.match(collections.at(-1).text, /<b>Collections<\/b>/);
  assert.ok(
    collections.at(-1).extra.reply_markup.inline_keyboard
      .flat()
      .some((button) => button.callback_data === "c:lunar-ords"),
  );

  const collection = await run(callback("c:lunar-ords", 1));
  assert.match(collection.at(-1).text, /Lunar Ords/);
  assert.ok(
    collection.at(-1).extra.reply_markup.inline_keyboard
      .flat()
      .some((button) => button.callback_data === "w:aura-dawn"),
  );

  const tags = await run(callback("act:tags", 1));
  assert.match(tags.at(-1).text, /Browse by tag/);
  assert.ok(
    tags.at(-1).extra.reply_markup.inline_keyboard
      .flat()
      .some((button) => button.callback_data === "t:sunrise"),
  );

  const tag = await run(callback("t:sunrise", 1));
  assert.match(tag.at(-1).text, /#sunrise/);
  assert.ok(
    tag.at(-1).extra.reply_markup.inline_keyboard
      .flat()
      .some((button) => button.callback_data === "w:aura-dawn"),
  );

  const creators = await run(callback("act:creators", 1));
  assert.match(creators.at(-1).text, /<b>Creators<\/b>/);
  assert.ok(
    creators.at(-1).extra.reply_markup.inline_keyboard
      .flat()
      .some((button) => button.callback_data === "cr:nina-vale"),
  );

  const creator = await run(callback("cr:nina-vale", 1));
  assert.match(creator.at(-1).text, /Nina Vale/);
  assert.ok(
    creator.at(-1).extra.reply_markup.inline_keyboard
      .flat()
      .some((button) => button.callback_data === "w:aura-dawn"),
  );

  const searchPrompt = await run(callback("act:search", 1));
  assert.match(searchPrompt.at(-1).text, /Search the archive/);

  const help = await run(callback("act:help", 1));
  assert.match(help.at(-1).text, /Coswaifus Bot — Help/);

  const noResults = await run(message("/search zzzz"));
  assert.match(noResults[0].text, /No works matched/);
  assert.ok(
    noResults[0].extra.reply_markup.inline_keyboard
      .flat()
      .some((button) => button.callback_data === "t:sunrise"),
  );
});

test("pagination moves between pages and back restores the list", async () => {
  ageVerified.clear();
  sessions.clear();
  const many = {
    ...catalog,
    works: Array.from({ length: 7 }, (_, index) => ({
      id: `w-${index + 1}`,
      title: `Work ${index + 1}`,
      creator: "Nina Vale",
      tags: ["sunrise"],
      views: 100 - index,
      collectionSlug: "lunar-ords",
    })),
  };
  global.fetch = async (url) => {
    if (String(url).endsWith("/api/catalog")) {
      return { ok: true, json: async () => many };
    }
    throw new Error(`unexpected fetch ${url}`);
  };

  await run(message("/start"));
  await run(callback("age:ok", 1));

  let result = await run(message("/latest"));
  assert.match(result[0].text, /page <b>1\/2<\/b>/);
  assert.ok(
    result[0].extra.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === "p:1"),
  );

  result = await run(callback("p:1", 1));
  assert.equal(result.at(-1).kind, "editMessageText");
  assert.match(result.at(-1).text, /page <b>2\/2<\/b>/);
  assert.ok(
    result.at(-1).extra.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === "p:0"),
  );

  result = await run(callback("back", 1));
  assert.match(result.at(-1).text, /page <b>2\/2<\/b>/);
});

test("age gate can be declined politely", async () => {
  ageVerified.clear();
  sessions.clear();

  const start = await run(message("/start"));
  const gateCallbacks = start[0].extra.reply_markup.inline_keyboard
    .flat()
    .map((button) => button.callback_data);
  assert.ok(gateCallbacks.includes("age:ok"));
  assert.ok(gateCallbacks.includes("age:no"));

  const declined = await run(callback("age:no", 1));
  assert.match(declined.at(-1).text, /adults 18\+ only/);
  assert.equal(ageVerified.has(42), false);
});
