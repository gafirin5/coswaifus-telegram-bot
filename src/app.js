import { Bot } from "grammy";
import {
  collectionWorks,
  creatorWorks,
  getCreator,
  getWork,
  latestWorks,
  popularWorks,
  searchWorks,
  tagWorks,
  trendingWorks,
} from "./search.js";
import {
  ageGateKeyboard,
  creatorUrl,
  emptyKeyboard,
  formatAgeDeclined,
  formatAgeGate,
  formatCryptoInvoice,
  formatAdminOnly,
  formatEmptyCatalog,
  formatHelp,
  formatMenu,
  formatNotFound,
  formatPaySupport,
  formatPaymentFailed,
  formatPreviewCaption,
  formatReceipt,
  formatRefundResult,
  formatStats,
  formatStatus,
  formatStoreMenu,
  formatTerms,
  formatUnavailable,
  formatWelcome,
  formatWorkDetail,
  mainMenuKeyboard,
  storeKeyboard,
  renderCollection,
  renderCollections,
  renderCreators,
  renderList,
  renderSearch,
  renderSearchPrompt,
  renderTags,
  tagUrl,
  webUrl,
  workCover,
} from "./format.js";
import { openLedger } from "./ledger.js";
import {
  CRYPTO_PACKAGE_LIST,
  PACKAGE_LIST,
  applyRefund,
  createOrder,
  failureMessage,
  getPackage,
  handlePreCheckoutQuery,
  invoiceForOrder,
  isAdminUser,
  planRefund,
  processSuccessfulPayment,
  supportUsername,
} from "./payments.js";
import {
  createCryptoInvoice,
  loadNowPaymentsConfig,
  reconcilePendingCryptoOrders,
} from "./nowpayments.js";

const token = process.env.TELEGRAM_BOT_TOKEN;
const apiBase = (process.env.COSWAIFUS_API_BASE ?? "http://127.0.0.1:5173").replace(/\/+$/, "");
const publicUrl = (process.env.COSWAIFUS_PUBLIC_URL ?? "").replace(/\/+$/, "");
const catalogTtlMs = Number(process.env.CATALOG_TTL_MS ?? 60000);
const pageSize = 5;
const nowPaymentsConfig = loadNowPaymentsConfig();

function mediaUrl(cover) {
  if (!cover) return "";
  if (/^https?:\/\//i.test(cover)) return cover;
  const base = (publicUrl || apiBase).replace(/\/+$/, "");
  return `${base}${cover.startsWith("/") ? cover : `/${cover}`}`;
}

if (!token) {
  console.error("TELEGRAM_BOT_TOKEN is required.");
  process.exit(1);
}

const ageVerified = new Set();
const sessions = new Map();

const bot = new Bot(token);
const ledger = openLedger();

function statusFor(userId, now = Date.now()) {
  return ledger.getUserStatus(userId, now);
}

function storeScreen(userId, now = Date.now()) {
  return {
    text: formatStoreMenu({
      packages: PACKAGE_LIST,
      status: statusFor(userId, now),
      now,
      crypto: {
        enabled: nowPaymentsConfig.enabled,
        prices: nowPaymentsConfig.prices,
        packages: CRYPTO_PACKAGE_LIST,
      },
    }),
    reply_markup: storeKeyboard(PACKAGE_LIST, {
      cryptoPackages: CRYPTO_PACKAGE_LIST,
      cryptoPrices: nowPaymentsConfig.prices,
    }),
  };
}

function chatIdOf(ctx) {
  return ctx.chat?.id ?? ctx.callbackQuery?.message?.chat?.id ?? null;
}

function safeError(error) {
  return error?.description ?? error?.message ?? "unknown error";
}

let catalogCache = { at: 0, data: null };
let catalogPromise = null;

async function getCatalog({ force = false } = {}) {
  const now = Date.now();
  if (!force && catalogCache.data && now - catalogCache.at < catalogTtlMs) {
    return catalogCache.data;
  }

  if (catalogPromise) return catalogPromise;

  catalogPromise = (async () => {
    try {
      const response = await fetch(`${apiBase}/api/catalog`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        throw new Error(`catalog HTTP ${response.status}`);
      }
      const data = await response.json();
      if (!data || !Array.isArray(data.works)) {
        throw new Error("catalog response is missing works");
      }
      catalogCache = { at: Date.now(), data };
      return data;
    } catch (error) {
      if (catalogCache.data) return catalogCache.data;
      throw error;
    } finally {
      catalogPromise = null;
    }
  })();

  return catalogPromise;
}

async function getCatalogOrNull(options) {
  try {
    return await getCatalog(options);
  } catch {
    return null;
  }
}

function sessionFor(chatId) {
  return sessions.get(chatId) ?? null;
}

function setSession(chatId, session) {
  sessions.set(chatId, session);
}

const SESSION_KINDS = new Set(["search", "list", "collection", "tag", "creator"]);

function titleForList(list) {
  if (list === "trending") {
    return { title: "Trending", emoji: "🔥", intro: ["What's hot in the archive right now 🚀"] };
  }
  if (list === "popular") {
    return { title: "Popular", emoji: "💎", intro: ["Most viewed works in the archive 👀"] };
  }
  return { title: "Latest", emoji: "🆕", intro: ["Fresh drops, newest first ✨"] };
}

function resultsFor(catalog, session) {
  const offset = session.page * pageSize;
  if (session.kind === "search") {
    return searchWorks(catalog, session.query, { limit: pageSize, offset });
  }
  if (session.kind === "collection") {
    return collectionWorks(catalog, session.slug, pageSize, offset);
  }
  if (session.kind === "tag") {
    return tagWorks(catalog, session.tag, pageSize, offset);
  }
  if (session.kind === "creator") {
    const creator = getCreator(catalog, session.slug);
    return creatorWorks(catalog, creator?.name ?? session.name ?? "", pageSize, offset);
  }
  if (session.list === "popular") return popularWorks(catalog, pageSize, offset);
  if (session.list === "trending") return trendingWorks(catalog, pageSize, offset);
  return latestWorks(catalog, pageSize, offset);
}

function renderSession(catalog, session, page = session.page) {
  const results = resultsFor(catalog, { ...session, page });

  if (session.kind === "search") {
    return renderSearch({
      catalog,
      query: session.query,
      items: results.items,
      total: results.total,
      page,
      pageSize,
      publicUrl,
    });
  }

  if (session.kind === "collection") {
    return renderCollection({
      catalog,
      slug: session.slug,
      items: results.items,
      total: results.total,
      page,
      pageSize,
      publicUrl,
    });
  }

  if (session.kind === "tag") {
    const url = tagUrl(publicUrl, session.tag);
    return renderList({
      catalog,
      title: `#${session.tag}`,
      emoji: "🏷",
      intro: [`Works tagged #${session.tag} ✨`],
      items: results.items,
      total: results.total,
      page,
      pageSize,
      publicUrl,
      extraRows: url ? [[["🌐 Open tag on site ↗", url]]] : [],
    });
  }

  if (session.kind === "creator") {
    const creator = getCreator(catalog, session.slug);
    const name = creator?.name ?? session.name ?? "Creator";
    const intro = creator
      ? [`👤 ${creator.works ?? results.total} works · 👀 ${creator.views ?? 0} views`]
      : [];
    const url = creatorUrl(publicUrl, session.slug);
    return renderList({
      catalog,
      title: name,
      emoji: "👤",
      intro,
      items: results.items,
      total: results.total,
      page,
      pageSize,
      publicUrl,
      extraRows: url ? [[["🌐 Open profile on site ↗", url]]] : [],
    });
  }

  return renderList({
    catalog,
    ...titleForList(session.list),
    items: results.items,
    total: results.total,
    page,
    pageSize,
    publicUrl,
  });
}

async function replyUnavailable(ctx) {
  await ctx.reply(formatUnavailable(), { parse_mode: "HTML", reply_markup: emptyKeyboard() });
}

async function replyEmpty(ctx) {
  await ctx.reply(formatEmptyCatalog(), { parse_mode: "HTML", reply_markup: emptyKeyboard() });
}

async function ensureCatalog(ctx) {
  const catalog = await getCatalogOrNull();
  if (!catalog) {
    await replyUnavailable(ctx);
    return null;
  }
  if (catalog.works.length === 0) {
    await replyEmpty(ctx);
    return null;
  }
  return catalog;
}

async function showScreen(ctx, rendered) {
  try {
    await ctx.editMessageText(rendered.text, {
      parse_mode: "HTML",
      reply_markup: rendered.reply_markup,
    });
  } catch (error) {
    const message = safeError(error);
    if (/message is not modified/i.test(message)) return;
    try {
      await ctx.reply(rendered.text, {
        parse_mode: "HTML",
        reply_markup: rendered.reply_markup,
      });
    } catch {
      /* ignore */
    }
  }
}

async function requireAge(ctx, chatId) {
  if (ageVerified.has(chatId)) return true;
  await ctx.answerCallbackQuery("Please confirm 18+ first — tap /start.");
  return false;
}

async function replyAgeGate(ctx) {
  await ctx.reply(formatAgeGate(ctx.from?.first_name), {
    parse_mode: "HTML",
    reply_markup: ageGateKeyboard(),
  });
}

async function sendSearch(ctx, query, page = 0) {
  const catalog = await ensureCatalog(ctx);
  if (!catalog) return;

  const results = searchWorks(catalog, query, { limit: pageSize, offset: page * pageSize });
  setSession(chatIdOf(ctx), { kind: "search", query, page });

  const rendered = renderSearch({
    catalog,
    query,
    items: results.items,
    total: results.total,
    page,
    pageSize,
    publicUrl,
  });
  await ctx.reply(rendered.text, {
    parse_mode: "HTML",
    reply_markup: rendered.reply_markup,
  });
}

async function sendList(ctx, list, page = 0) {
  const catalog = await ensureCatalog(ctx);
  if (!catalog) return;

  setSession(chatIdOf(ctx), { kind: "list", list, page });
  const rendered = renderSession(catalog, { kind: "list", list }, page);
  await ctx.reply(rendered.text, {
    parse_mode: "HTML",
    reply_markup: rendered.reply_markup,
  });
}

async function sendCollection(ctx, slug) {
  const catalog = await ensureCatalog(ctx);
  if (!catalog) return;

  setSession(chatIdOf(ctx), { kind: "collection", slug, page: 0 });
  const rendered = renderSession(catalog, { kind: "collection", slug }, 0);
  await ctx.reply(rendered.text, {
    parse_mode: "HTML",
    reply_markup: rendered.reply_markup,
  });
}

async function sendTag(ctx, tag) {
  const catalog = await ensureCatalog(ctx);
  if (!catalog) return;

  setSession(chatIdOf(ctx), { kind: "tag", tag, page: 0 });
  const rendered = renderSession(catalog, { kind: "tag", tag }, 0);
  await ctx.reply(rendered.text, {
    parse_mode: "HTML",
    reply_markup: rendered.reply_markup,
  });
}

async function sendCreator(ctx, slug) {
  const catalog = await ensureCatalog(ctx);
  if (!catalog) return;

  const creator = getCreator(catalog, slug);
  if (!creator) {
    await ctx.reply("👤 That creator is no longer in the archive.\n\nTry browsing Creators from the menu.", {
      parse_mode: "HTML",
      reply_markup: emptyKeyboard(),
    });
    return;
  }

  setSession(chatIdOf(ctx), { kind: "creator", slug, name: creator.name, page: 0 });
  const rendered = renderSession(catalog, { kind: "creator", slug, name: creator.name }, 0);
  await ctx.reply(rendered.text, {
    parse_mode: "HTML",
    reply_markup: rendered.reply_markup,
  });
}

async function sendWork(ctx, work) {
  if (!work) {
    await ctx.reply(formatNotFound(), { parse_mode: "HTML", reply_markup: emptyKeyboard() });
    return;
  }

  const catalog = await getCatalog();
  const rendered = formatWorkDetail({ catalog, work, publicUrl });
  await ctx.reply(rendered.text, {
    parse_mode: "HTML",
    reply_markup: rendered.reply_markup,
  });
}

async function sendRandom(ctx) {
  const catalog = await ensureCatalog(ctx);
  if (!catalog) return;

  const work = catalog.works[Math.floor(Math.random() * catalog.works.length)];
  setSession(chatIdOf(ctx), { kind: "random" });
  await sendWork(ctx, work);
}

async function showMenu(ctx, { edit = true } = {}) {
  const catalog = await getCatalogOrNull();
  const rendered = { text: formatMenu(catalog, publicUrl), reply_markup: mainMenuKeyboard() };
  if (edit) {
    await showScreen(ctx, rendered);
  } else {
    await ctx.reply(rendered.text, { parse_mode: "HTML", reply_markup: rendered.reply_markup });
  }
}

async function handleCallback(ctx) {
  const data = ctx.callbackQuery?.data ?? "";
  const chatId = chatIdOf(ctx);

  if (data === "age:ok") {
    ageVerified.add(chatId);
    await ctx.answerCallbackQuery("Welcome in! 🎉");
    await showMenu(ctx);
    return;
  }

  if (data === "age:no") {
    await ctx.answerCallbackQuery();
    await showScreen(ctx, {
      text: formatAgeDeclined(),
      reply_markup: { inline_keyboard: [] },
    });
    return;
  }

  if (data === "menu") {
    if (!(await requireAge(ctx, chatId))) return;
    await ctx.answerCallbackQuery();
    await showMenu(ctx);
    return;
  }

  if (data === "act:refresh") {
    if (!(await requireAge(ctx, chatId))) return;
    await ctx.answerCallbackQuery("Refreshing the archive… 🔄");
    const catalog = await getCatalogOrNull({ force: true });
    await showScreen(ctx, { text: formatMenu(catalog, publicUrl), reply_markup: mainMenuKeyboard() });
    return;
  }

  if (data === "act:search") {
    if (!(await requireAge(ctx, chatId))) return;
    await ctx.answerCallbackQuery();
    await showScreen(ctx, renderSearchPrompt());
    return;
  }

  if (data === "act:trending" || data === "act:latest" || data === "act:popular") {
    if (!(await requireAge(ctx, chatId))) return;
    await ctx.answerCallbackQuery();
    await sendList(ctx, data.slice("act:".length), 0);
    return;
  }

  if (data === "act:random") {
    if (!(await requireAge(ctx, chatId))) return;
    await ctx.answerCallbackQuery("Rolling the dice… 🎲");
    await sendRandom(ctx);
    return;
  }

  if (data === "act:collections" || data === "act:tags" || data === "act:creators") {
    if (!(await requireAge(ctx, chatId))) return;
    await ctx.answerCallbackQuery();
    const catalog = await getCatalogOrNull();
    if (!catalog) {
      await showScreen(ctx, { text: formatUnavailable(), reply_markup: emptyKeyboard() });
      return;
    }
    let rendered;
    if (data === "act:collections") rendered = renderCollections({ catalog });
    else if (data === "act:tags") rendered = renderTags({ catalog });
    else rendered = renderCreators({ catalog });
    await showScreen(ctx, rendered);
    return;
  }

  if (data === "act:help") {
    if (!(await requireAge(ctx, chatId))) return;
    await ctx.answerCallbackQuery();
    await showScreen(ctx, { text: formatHelp(publicUrl), reply_markup: mainMenuKeyboard() });
    return;
  }

  if (data === "act:store") {
    if (!(await requireAge(ctx, chatId))) return;
    await ctx.answerCallbackQuery();
    await showScreen(ctx, storeScreen(ctx.from?.id ?? chatId));
    return;
  }

  if (data === "act:terms") {
    if (!(await requireAge(ctx, chatId))) return;
    await ctx.answerCallbackQuery();
    await showScreen(ctx, {
      text: formatTerms(),
      reply_markup: storeKeyboard(PACKAGE_LIST, {
        cryptoPackages: CRYPTO_PACKAGE_LIST,
        cryptoPrices: nowPaymentsConfig.prices,
      }),
    });
    return;
  }

  if (data === "act:support") {
    if (!(await requireAge(ctx, chatId))) return;
    await ctx.answerCallbackQuery();
    await showScreen(ctx, {
      text: formatPaySupport({ supportUsername: supportUsername() }),
      reply_markup: mainMenuKeyboard(),
    });
    return;
  }

  if (data.startsWith("paycrypto:")) {
    if (!(await requireAge(ctx, chatId))) return;
    const packageId = data.slice("paycrypto:".length);
    const pkg = getPackage(packageId);
    if (!pkg) {
      await ctx.answerCallbackQuery("That package is no longer available.");
      await showScreen(ctx, storeScreen(ctx.from?.id ?? chatId));
      return;
    }
    const userId = ctx.from?.id;
    if (!userId) {
      await ctx.answerCallbackQuery("Could not identify your account.");
      return;
    }
    await ctx.answerCallbackQuery(`Creating crypto invoice for ${pkg.title}…`);
    try {
      const result = await createCryptoInvoice({
        ledger,
        userId,
        chatId,
        packageId: pkg.id,
        config: nowPaymentsConfig,
        fetchImpl: globalThis.fetch,
      });
      if (!result.ok) {
        if (result.code === "crypto_disabled") {
          await ctx.reply(result.message, {
            parse_mode: "HTML",
            reply_markup: storeKeyboard(PACKAGE_LIST, {
              cryptoPackages: CRYPTO_PACKAGE_LIST,
              cryptoPrices: nowPaymentsConfig.prices,
            }),
          });
        } else {
          await ctx.reply(formatPaymentFailed(result.message), { parse_mode: "HTML" });
        }
        return;
      }
      const text = formatCryptoInvoice({
        order: result.order,
        package: pkg,
        invoiceUrl: result.invoiceUrl,
        priceAmount: result.priceAmount,
        priceCurrency: result.priceCurrency,
      });
      await ctx.reply(text, {
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [{ text: "Pay with crypto ↗", url: result.invoiceUrl }],
            [
              { text: "⭐ Premium", callback_data: "act:store" },
              { text: "🏠 Menu", callback_data: "menu" },
            ],
          ],
        },
      });
    } catch (error) {
      console.error("crypto invoice failed:", safeError(error));
      await ctx.reply(formatPaymentFailed(failureMessage("invoice_failed")), { parse_mode: "HTML" });
    }
    return;
  }

  if (data.startsWith("pay:")) {
    if (!(await requireAge(ctx, chatId))) return;
    const packageId = data.slice("pay:".length);
    const pkg = getPackage(packageId);
    if (!pkg) {
      await ctx.answerCallbackQuery("That package is no longer available.");
      await showScreen(ctx, storeScreen(ctx.from?.id ?? chatId));
      return;
    }
    const userId = ctx.from?.id;
    if (!userId) {
      await ctx.answerCallbackQuery("Could not identify your account.");
      return;
    }
    await ctx.answerCallbackQuery(`Opening invoice for ${pkg.title}…`);
    try {
      const order = createOrder(ledger, { userId, chatId, packageId: pkg.id });
      const invoice = invoiceForOrder(order);
      await ctx.api.sendInvoice(chatId, invoice.title, invoice.description, invoice.payload, invoice.currency, invoice.prices, {
        start_parameter: invoice.start_parameter,
      });
    } catch (error) {
      console.error("invoice failed:", safeError(error));
      await ctx.reply(formatPaymentFailed(failureMessage("invoice_failed")), { parse_mode: "HTML" });
    }
    return;
  }

  if (data === "back") {
    if (!(await requireAge(ctx, chatId))) return;
    await ctx.answerCallbackQuery();
    const session = sessionFor(chatId);
    if (session && SESSION_KINDS.has(session.kind)) {
      const catalog = await getCatalogOrNull();
      if (!catalog) {
        await showScreen(ctx, { text: formatUnavailable(), reply_markup: emptyKeyboard() });
        return;
      }
      await showScreen(ctx, renderSession(catalog, session));
      return;
    }
    await showScreen(ctx, {
      text: "🕘 No previous list to go back to.\n\nPick something from the menu below 👇",
      reply_markup: mainMenuKeyboard(),
    });
    return;
  }

  if (data.startsWith("w:")) {
    if (!(await requireAge(ctx, chatId))) return;
    await ctx.answerCallbackQuery();
    const catalog = await getCatalogOrNull();
    if (!catalog) {
      await replyUnavailable(ctx);
      return;
    }
    const work = getWork(catalog, data.slice(2));
    if (!work) {
      await ctx.reply(formatNotFound(), { parse_mode: "HTML", reply_markup: emptyKeyboard() });
      return;
    }
    await sendWork(ctx, work);
    return;
  }

  if (data.startsWith("i:")) {
    if (!(await requireAge(ctx, chatId))) return;
    await ctx.answerCallbackQuery();
    const catalog = await getCatalogOrNull();
    if (!catalog) {
      await replyUnavailable(ctx);
      return;
    }
    const work = getWork(catalog, data.slice(2));
    if (!work) {
      await ctx.reply(formatNotFound(), { parse_mode: "HTML", reply_markup: emptyKeyboard() });
      return;
    }
    const cover = workCover(work);
    if (!cover) {
      await ctx.reply("🖼 This work has no preview image yet — open it on the site to see the full gallery.", {
        parse_mode: "HTML",
      });
      return;
    }
    const url = webUrl(publicUrl, work);
    try {
      await ctx.replyWithPhoto(mediaUrl(cover), {
        caption: formatPreviewCaption({ catalog, work }),
        parse_mode: "HTML",
        ...(url ? { reply_markup: { inline_keyboard: [[{ text: "🌐 Open on Coswaifus ↗", url }]] } } : {}),
      });
    } catch (error) {
      console.error("preview failed:", safeError(error));
      await ctx.reply("😵 Preview unavailable right now. Open the work in the browser instead.");
    }
    return;
  }

  if (data.startsWith("c:")) {
    if (!(await requireAge(ctx, chatId))) return;
    await ctx.answerCallbackQuery();
    await sendCollection(ctx, data.slice(2));
    return;
  }

  if (data.startsWith("t:")) {
    if (!(await requireAge(ctx, chatId))) return;
    await ctx.answerCallbackQuery();
    await sendTag(ctx, data.slice(2));
    return;
  }

  if (data.startsWith("cr:")) {
    if (!(await requireAge(ctx, chatId))) return;
    await ctx.answerCallbackQuery();
    await sendCreator(ctx, data.slice(3));
    return;
  }

  if (data.startsWith("p:")) {
    if (!(await requireAge(ctx, chatId))) return;
    await ctx.answerCallbackQuery();
    const page = Number(data.slice(2));
    const session = sessionFor(chatId);
    if (!session || !SESSION_KINDS.has(session.kind) || !Number.isInteger(page) || page < 0) {
      await ctx.reply("↩️ That page is no longer available. Run the search or list again.", {
        parse_mode: "HTML",
        reply_markup: emptyKeyboard(),
      });
      return;
    }
    const catalog = await getCatalogOrNull();
    if (!catalog) {
      await showScreen(ctx, { text: formatUnavailable(), reply_markup: emptyKeyboard() });
      return;
    }
    const results = resultsFor(catalog, { ...session, page });
    const pages = Math.max(1, Math.ceil(Math.max(results.total, 1) / pageSize));
    if (results.total === 0 || page >= pages) {
      await ctx.reply("↩️ That page is empty now. Try opening the list again.", {
        parse_mode: "HTML",
        reply_markup: emptyKeyboard(),
      });
      return;
    }
    setSession(chatId, { ...session, page });
    await showScreen(ctx, renderSession(catalog, session, page));
    return;
  }

  await ctx.answerCallbackQuery("That button is out of date — tap /start for a fresh menu.");
}

async function runGuarded(ctx, fn) {
  if (!ageVerified.has(ctx.chat.id)) {
    await replyAgeGate(ctx);
    return;
  }
  try {
    await fn();
  } catch (error) {
    console.error("command failed:", safeError(error));
    await replyUnavailable(ctx);
  }
}

bot.command("start", async (ctx) => {
  if (ageVerified.has(ctx.chat.id)) {
    await showMenu(ctx, { edit: false });
    return;
  }

  await ctx.reply(formatWelcome(ctx.from?.first_name), {
    parse_mode: "HTML",
    reply_markup: ageGateKeyboard(),
  });
});

bot.command("help", async (ctx) => {
  await ctx.reply(formatHelp(publicUrl), {
    parse_mode: "HTML",
    reply_markup: ageVerified.has(ctx.chat.id) ? mainMenuKeyboard() : undefined,
  });
});

bot.command("search", async (ctx) => {
  if (!ageVerified.has(ctx.chat.id)) {
    await replyAgeGate(ctx);
    return;
  }
  const query = (ctx.message?.text ?? "").slice("/search".length).trim();
  if (!query) {
    const rendered = renderSearchPrompt();
    await ctx.reply(rendered.text, { parse_mode: "HTML", reply_markup: rendered.reply_markup });
    return;
  }
  try {
    await sendSearch(ctx, query, 0);
  } catch (error) {
    console.error("search failed:", safeError(error));
    await replyUnavailable(ctx);
  }
});

bot.command("random", (ctx) => runGuarded(ctx, () => sendRandom(ctx)));
bot.command("trending", (ctx) => runGuarded(ctx, () => sendList(ctx, "trending", 0)));
bot.command("latest", (ctx) => runGuarded(ctx, () => sendList(ctx, "latest", 0)));
bot.command("popular", (ctx) => runGuarded(ctx, () => sendList(ctx, "popular", 0)));

bot.command("collections", (ctx) =>
  runGuarded(ctx, async () => {
    const catalog = await getCatalog();
    const rendered = renderCollections({ catalog });
    await ctx.reply(rendered.text, { parse_mode: "HTML", reply_markup: rendered.reply_markup });
  }),
);

bot.command("tags", (ctx) =>
  runGuarded(ctx, async () => {
    const catalog = await getCatalog();
    const rendered = renderTags({ catalog });
    await ctx.reply(rendered.text, { parse_mode: "HTML", reply_markup: rendered.reply_markup });
  }),
);

bot.command("creators", (ctx) =>
  runGuarded(ctx, async () => {
    const catalog = await getCatalog();
    const rendered = renderCreators({ catalog });
    await ctx.reply(rendered.text, { parse_mode: "HTML", reply_markup: rendered.reply_markup });
  }),
);

bot.command(["premium", "store"], (ctx) =>
  runGuarded(ctx, async () => {
    const rendered = storeScreen(ctx.from?.id ?? ctx.chat.id);
    await ctx.reply(rendered.text, { parse_mode: "HTML", reply_markup: rendered.reply_markup });
  }),
);

bot.command(["status", "mystatus"], (ctx) =>
  runGuarded(ctx, async () => {
    const userId = ctx.from?.id ?? ctx.chat.id;
    const now = Date.now();
    let reconciled = { checked: 0, updated: [] };
    try {
      reconciled = await reconcilePendingCryptoOrders({
        ledger,
        userId,
        config: nowPaymentsConfig,
        fetchImpl: globalThis.fetch,
        now,
      });
    } catch (error) {
      console.error("crypto status refresh failed:", safeError(error));
    }
    await ctx.reply(formatStatus({ status: statusFor(userId, now), now }), {
      parse_mode: "HTML",
      reply_markup: mainMenuKeyboard(),
    });
    for (const result of reconciled.updated) {
      const paidAt = Date.now();
      await ctx.reply(
        formatReceipt({
          order: result.order,
          package: result.package,
          status: statusFor(userId, paidAt),
          now: paidAt,
        }),
        { parse_mode: "HTML", reply_markup: mainMenuKeyboard() },
      );
    }
  }),
);

bot.command("terms", async (ctx) => {
  await ctx.reply(formatTerms(), {
    parse_mode: "HTML",
    reply_markup: storeKeyboard(PACKAGE_LIST, {
      cryptoPackages: CRYPTO_PACKAGE_LIST,
      cryptoPrices: nowPaymentsConfig.prices,
    }),
  });
});

bot.command(["paysupport", "support"], async (ctx) => {
  await ctx.reply(formatPaySupport({ supportUsername: supportUsername() }), {
    parse_mode: "HTML",
    reply_markup: mainMenuKeyboard(),
  });
});

bot.command("paystats", async (ctx) => {
  if (!isAdminUser(ctx.from?.id)) {
    await ctx.reply(formatAdminOnly());
    return;
  }
  try {
    ledger.expirePendingOrders(Date.now());
    await ctx.reply(formatStats(ledger.getStats()), { parse_mode: "HTML" });
  } catch (error) {
    console.error("paystats failed:", safeError(error));
    await ctx.reply("Could not read payment stats right now.");
  }
});

bot.command("refund", async (ctx) => {
  if (!isAdminUser(ctx.from?.id)) {
    await ctx.reply(formatAdminOnly());
    return;
  }
  const chargeId = (ctx.message?.text ?? "").split(/\s+/).slice(1).join(" ").trim();
  try {
    const plan = planRefund({ ledger, chargeId });
    if (!plan.ok) {
      await ctx.reply(`⚠️ ${plan.message}`);
      return;
    }
    if (plan.duplicate) {
      await ctx.reply(formatRefundResult({ ...plan, duplicate: true }), { parse_mode: "HTML" });
      return;
    }

    let alreadyRefunded = false;
    try {
      await ctx.api.refundStarPayment(plan.order.userId, chargeId);
    } catch (error) {
      const message = safeError(error);
      if (/CHARGE_ALREADY_REFUNDED|already refunded/i.test(message)) {
        alreadyRefunded = true;
      } else {
        console.error("refund failed:", message);
        await ctx.reply(`❌ Telegram refused the refund: ${message}`);
        return;
      }
    }

    const applied = applyRefund({ ledger, order: plan.order, now: Date.now() });
    await ctx.reply(
      formatRefundResult({ order: applied.order, package: plan.package, effect: applied.effect, duplicate: applied.duplicate }),
      { parse_mode: "HTML" },
    );
    if (!alreadyRefunded) {
      await ctx.api
        .sendMessage(
          applied.order.userId,
          `↩️ Your refund for <b>${plan.package.title}</b> (${applied.order.stars} ⭐) was issued. The matching perk was adjusted.`,
          { parse_mode: "HTML" },
        )
        .catch(() => {});
    }
  } catch (error) {
    console.error("refund failed:", safeError(error));
    await ctx.reply("Refund failed while updating the ledger. Check /paystats and try again.");
  }
});

bot.on("pre_checkout_query", async (ctx) => {
  const query = ctx.preCheckoutQuery;
  try {
    const result = handlePreCheckoutQuery({ ledger, query, now: Date.now() });
    if (result.ok) {
      await ctx.answerPreCheckoutQuery(true);
    } else {
      await ctx.answerPreCheckoutQuery(false, { error_message: result.errorMessage });
    }
  } catch (error) {
    console.error("pre-checkout failed:", safeError(error));
    await ctx
      .answerPreCheckoutQuery(false, { error_message: "Something went wrong while checking this order. Please try again from /premium." })
      .catch(() => {});
  }
});

bot.on("message:successful_payment", async (ctx) => {
  const payment = ctx.message?.successful_payment;
  const userId = ctx.from?.id ?? ctx.chat.id;
  try {
    const result = processSuccessfulPayment({ ledger, payment, fromUserId: userId, now: Date.now() });
    if (!result.ok) {
      console.error("successful_payment rejected:", result.code);
      await ctx.reply(
        formatPaymentFailed(`${result.message}${payment?.telegram_payment_charge_id ? ` Charge id: ${payment.telegram_payment_charge_id}.` : ""}`),
        { parse_mode: "HTML" },
      );
      return;
    }
    await ctx.reply(
      formatReceipt({
        order: result.order,
        package: result.package,
        status: result.status,
        now: Date.now(),
        duplicate: result.duplicate,
      }),
      { parse_mode: "HTML", reply_markup: mainMenuKeyboard() },
    );
  } catch (error) {
    console.error("successful_payment failed:", safeError(error));
    await ctx.reply(formatPaymentFailed(failureMessage("internal_error")), { parse_mode: "HTML" });
  }
});

bot.on("message", async (ctx) => {
  const text = ctx.message?.text ?? "";
  if (!text) return;

  if (text.startsWith("/")) {
    return;
  }

  if (!ageVerified.has(ctx.chat.id)) {
    await replyAgeGate(ctx);
    return;
  }

  try {
    await sendSearch(ctx, text, 0);
  } catch (error) {
    console.error("search failed:", safeError(error));
    await replyUnavailable(ctx);
  }
});

bot.on("callback_query", handleCallback);

bot.catch((error, ctx) => {
  console.error("handler error:", safeError(error));
  ctx.reply("Something went wrong. Please try again.").catch(() => {});
});

export { bot, ageVerified, sessions, ledger };
