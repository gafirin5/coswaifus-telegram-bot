export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function truncate(value, max = 40) {
  const text = String(value ?? "").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function formatCount(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${m >= 10 ? Math.round(m) : m.toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (n >= 1_000) {
    const k = n / 1_000;
    return `${k >= 10 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, "")}k`;
  }
  return String(n);
}

const TIER_LABELS = {
  innocent: "🌿 Innocent",
  lewd: "🔥 Lewd",
  sinful: "😈 Sinful",
};

export function tierLabel(tier) {
  return TIER_LABELS[String(tier ?? "").toLowerCase()] ?? "";
}

export function formatDate(value) {
  if (value === null || value === undefined || value === "") return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function slugify(value, fallback = "") {
  const base = String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return base || fallback;
}

export function tagSlug(tag) {
  const normalized = String(tag ?? "")
    .trim()
    .replace(/^#+/, "")
    .toLowerCase();
  if (!normalized) return "";
  return slugify(normalized, "") || encodeURIComponent(normalized);
}

function baseUrl(publicUrl) {
  return String(publicUrl ?? "").replace(/\/+$/, "");
}

export function webUrl(publicUrl, work) {
  const base = baseUrl(publicUrl);
  if (!base || !work?.id) return "";
  return `${base}/collection/${encodeURIComponent(work.id)}`;
}

export function collectionUrl(publicUrl, slug) {
  const base = baseUrl(publicUrl);
  if (!base || !slug) return "";
  return `${base}/collection/${encodeURIComponent(slug)}`;
}

export function tagUrl(publicUrl, tag) {
  const base = baseUrl(publicUrl);
  const slug = tagSlug(tag);
  if (!base || !slug) return "";
  return `${base}/tags/${slug}`;
}

export function creatorUrl(publicUrl, slug) {
  const base = baseUrl(publicUrl);
  if (!base || !slug) return "";
  return `${base}/cosplayers/${encodeURIComponent(slug)}`;
}

export function workCover(work) {
  if (!work) return "";
  if (work.cover) return work.cover;
  const photos = Array.isArray(work.photos) ? work.photos : [];
  const photo = photos.find((candidate) => candidate?.id === work.coverPhotoId) ?? photos[0];
  if (photo?.url) return photo.url;
  if (photo?.file) return `/media/${photo.file}`;
  return "";
}

function button(text, target) {
  if (/^https?:\/\//i.test(target)) return { text, url: target };
  return { text, callback_data: target };
}

function keyboard(rows) {
  return {
    inline_keyboard: rows
      .filter((row) => Array.isArray(row) && row.length > 0)
      .map((row) => row.map(([text, target]) => button(text, target))),
  };
}

function chunk(items, size) {
  const rows = [];
  for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size));
  return rows;
}

export function mainMenuKeyboard() {
  return keyboard([
    [["🔥 Trending", "act:trending"], ["🆕 Latest", "act:latest"]],
    [["💎 Popular", "act:popular"], ["🎲 Random", "act:random"]],
    [["📚 Collections", "act:collections"], ["🏷 Tags", "act:tags"]],
    [["👤 Creators", "act:creators"], ["🔍 Search", "act:search"]],
    [["⭐ Premium", "act:store"], ["ℹ️ Help", "act:help"]],
  ]);
}

export function ageGateKeyboard() {
  return keyboard([
    [["🔞 I'm 18+ — let me in", "age:ok"]],
    [["No, take me out", "age:no"]],
  ]);
}

export function emptyKeyboard() {
  return keyboard([
    [["🔄 Refresh", "act:refresh"], ["🏠 Menu", "menu"]],
  ]);
}

function collectionMap(catalog) {
  return new Map(
    (catalog?.collections ?? [])
      .filter((collection) => collection?.slug)
      .map((collection) => [collection.slug, collection.title ?? collection.name ?? collection.slug]),
  );
}

function findCollection(catalog, slug) {
  return (catalog?.collections ?? []).find((collection) => collection?.slug === slug) ?? null;
}

export function workTitle(work) {
  return escapeHtml(truncate(work?.title ?? "Untitled work", 120));
}

function workLines({ work, number, catalog, badge, showTags = false }) {
  const collections = collectionMap(catalog);
  const lines = [];
  lines.push(`${badge ?? `${number}.`} <b>${workTitle(work)}</b>`);

  const who = [];
  if (work.creator) who.push(`👤 ${escapeHtml(work.creator)}`);
  if (work.character) who.push(`🧵 ${escapeHtml(work.character)}`);
  if (who.length) lines.push(who.join(" · "));

  const meta = [];
  if (work.views !== undefined && work.views !== null) {
    meta.push(`👀 ${formatCount(work.views)} views`);
  }
  if (work.collectionSlug && collections.has(work.collectionSlug)) {
    meta.push(`📚 ${escapeHtml(collections.get(work.collectionSlug))}`);
  }
  const tier = tierLabel(work.tier);
  if (tier) meta.push(tier);
  if (meta.length) lines.push(meta.join(" · "));

  if (showTags && work.tags?.length) {
    lines.push(`🏷 ${work.tags.slice(0, 8).map((tag) => `#${escapeHtml(tag)}`).join(" ")}`);
  }
  return lines;
}

export function formatWelcome(firstName) {
  const name = escapeHtml(firstName ?? "there");
  return [
    `✨ Welcome to <b>Coswaifus</b>, <b>${name}</b>!`,
    "",
    "Your little gateway to the Coswaifus archive — discover character works, stumble on a random pick, or see what everyone is looking at. 🎨",
    "",
    "🔞 This bot is for adults 18+ only. Please confirm your age before we open the door.",
    "",
    "<b>What you can do</b>",
    "🔍 <code>/search &lt;keyword&gt;</code> — titles, creators, characters, tags",
    "🎲 <code>/random</code> — a surprise pick",
    "🔥 <code>/trending</code> — hot right now",
    "🆕 <code>/latest</code> — freshest additions",
    "💎 <code>/popular</code> — most viewed",
    "ℹ️ <code>/help</code> — everything else",
  ].join("\n");
}

export function formatMenu(catalog, publicUrl) {
  const works = catalog?.works?.length ?? 0;
  const collections = catalog?.collections?.length ?? 0;
  const creators = catalog?.creators?.length ?? 0;

  const stats = works > 0
    ? `📊 <b>${formatCount(works)}</b> works · <b>${formatCount(collections)}</b> collections · <b>${formatCount(creators)}</b> creators`
    : "🚧 The archive is still warming up — no works yet. Check back soon!";

  return [
    "✨ <b>Coswaifus Assistant</b>",
    "",
    stats,
    "",
    "Pick your adventure 👇",
    "🔥 Trending · 🆕 Latest · 💎 Popular",
    "📚 Collections · 🏷 Tags · 👤 Creators",
    "🎲 Random · 🔍 Search · ⭐ Premium",
  ].join("\n");
}

export function formatAgeGate(firstName) {
  const name = escapeHtml(firstName ?? "there");
  return [
    `👋 Hey <b>${name}</b>, welcome to <b>Coswaifus</b>!`,
    "",
    "This bot is for adults 18+ only and showcases adult character artwork. Please confirm your age to continue.",
    "",
    "🔞 Are you 18 or older?",
  ].join("\n");
}

export function formatAgeDeclined() {
  return [
    "No worries — this bot is for adults 18+ only. 👋",
    "",
    "Come back anytime once you're 18+. Take care!",
  ].join("\n");
}

export function formatHelp(publicUrl) {
  return [
    "📖 <b>Coswaifus Bot — Help</b>",
    "",
    "<b>🔍 Search</b>",
    "<code>/search &lt;keyword&gt;</code> — titles, creators, characters, tags and collections",
    "Or just type any keyword to search.",
    "",
    "<b>🧭 Browse</b>",
    "🔥 <code>/trending</code> — hot right now",
    "🆕 <code>/latest</code> — newest works",
    "💎 <code>/popular</code> — most viewed",
    "🎲 <code>/random</code> — a random pick",
    "📚 <code>/collections</code> · 🏷 <code>/tags</code> · 👤 <code>/creators</code>",
    "",
    "<b>⭐ Premium</b>",
    "<code>/premium</code> — packages and current status (alias <code>/store</code>)",
    "<code>/status</code> — your badge and Premium time",
    "<code>/terms</code> · <code>/paysupport</code> — payment terms and refund help",
    "",
    "<b>🎛 Buttons</b>",
    "Tap any result to open it, <b>Preview</b> for a cover image, <b>Back</b> to return to your list, or follow a tag, creator or collection.",
    "",
    "<b>ℹ️ Good to know</b>",
    "• Works open on the Coswaifus website.",
    "• If the site is only reachable on your private network, links may not open from outside it.",
    "• This bot is read-only for the archive: browsing never changes it. Purchases only unlock bot perks.",
  ].join("\n");
}

export function formatNoResults(query) {
  return [
    `🔍 No works matched <b>${escapeHtml(query)}</b>.`,
    "",
    "Try a shorter keyword, a creator's name, a character, or a tag.",
  ].join("\n");
}

export function formatEmptyCatalog() {
  return [
    "🚧 The Coswaifus archive is still empty right now.",
    "",
    "New works are on the way — tap Refresh in a bit or check back later. Meanwhile, the menu is all yours. 🎨",
  ].join("\n");
}

export function formatUnavailable() {
  return [
    "😵 The Coswaifus archive is temporarily unavailable.",
    "",
    "Give it a moment and try again — the door will open shortly.",
  ].join("\n");
}

export function formatRandomEmpty() {
  return "🎲 Nothing to pick yet — the archive is still empty.\n\nCheck back soon!";
}

export function formatNotFound() {
  return "🕵️ That work is no longer in the archive.\n\nTry a new search — or tap Random for a surprise.";
}

export function renderSearchPrompt() {
  return {
    text: [
      "🔍 <b>Search the archive</b>",
      "",
      "Send me any keyword — a title, creator, character or tag — and I'll find matching works.",
      "",
      "Try something like <code>aurora</code> or <code>fantasy</code>.",
    ].join("\n"),
    reply_markup: keyboard([
      [["🎲 Surprise me", "act:random"], ["🏠 Menu", "menu"]],
    ]),
  };
}

export function renderSearch({ catalog, query, items, total, page, pageSize = 5, publicUrl }) {
  if (total === 0) {
    const tags = (catalog?.popularTags ?? []).slice(0, 6);
    const rows = chunk(tags.map((tag) => [`🏷 #${truncate(tag, 22)}`, `t:${tag}`]), 2);
    rows.push([["🎲 Surprise me", "act:random"], ["🏠 Menu", "menu"]]);
    return { text: formatNoResults(query), reply_markup: keyboard(rows) };
  }

  const pages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(0, page), pages - 1);
  const start = safePage * pageSize + 1;
  const end = Math.min(start + items.length - 1, total);

  const lines = [
    `🔍 <b>Results for</b> “${escapeHtml(query)}”`,
    `Showing <b>${start}–${end}</b> of <b>${total}</b>${pages > 1 ? ` · page <b>${safePage + 1}/${pages}</b>` : ""}`,
    "",
  ];

  items.forEach((work, index) => {
    const number = safePage * pageSize + index + 1;
    lines.push(...workLines({ work, number, catalog, showTags: true }), "");
  });

  const rows = items.map((work, index) => {
    const number = safePage * pageSize + index + 1;
    return [[`${number}. ${truncate(work.title, 34)}`, `w:${work.id}`]];
  });

  if (pages > 1) {
    const nav = [];
    if (safePage > 0) nav.push(["◀️ Prev", `p:${safePage - 1}`]);
    if (safePage < pages - 1) nav.push(["Next ▶️", `p:${safePage + 1}`]);
    if (nav.length) rows.push(nav);
  }
  rows.push([["🎲 Surprise me", "act:random"], ["🏠 Menu", "menu"]]);

  return { text: lines.join("\n").trimEnd(), reply_markup: keyboard(rows) };
}

export function renderList({
  catalog,
  title,
  emoji = "✨",
  intro = [],
  items,
  total = items.length,
  page = 0,
  pageSize = 5,
  publicUrl,
  extraRows = [],
}) {
  const pages = Math.max(1, Math.ceil(Math.max(total, 1) / pageSize));
  const safePage = Math.min(Math.max(0, page), pages - 1);
  const start = total === 0 ? 0 : safePage * pageSize + 1;
  const end = Math.min(start + items.length - 1, total);

  const lines = [`${emoji} <b>${escapeHtml(title)}</b>`];
  for (const line of intro) lines.push(line === "" ? "" : escapeHtml(line));
  if (total > 0) {
    lines.push(`Showing <b>${start}–${end}</b> of <b>${total}</b>${pages > 1 ? ` · page <b>${safePage + 1}/${pages}</b>` : ""}`);
  } else {
    lines.push("Nothing here yet — check back soon 🫧");
  }
  lines.push("");

  const medals = ["🥇", "🥈", "🥉"];
  items.forEach((work, index) => {
    const number = safePage * pageSize + index + 1;
    const badge = safePage === 0 && index < 3 ? medals[index] : `${number}.`;
    lines.push(...workLines({ work, number, catalog, badge, showTags: false }), "");
  });

  const rows = items.map((work, index) => {
    const number = safePage * pageSize + index + 1;
    return [[`${number}. ${truncate(work.title, 34)}`, `w:${work.id}`]];
  });

  if (pages > 1) {
    const nav = [];
    if (safePage > 0) nav.push(["◀️ Prev", `p:${safePage - 1}`]);
    if (safePage < pages - 1) nav.push(["Next ▶️", `p:${safePage + 1}`]);
    if (nav.length) rows.push(nav);
  }
  for (const row of extraRows) rows.push(row);
  rows.push([["🎲 Surprise me", "act:random"], ["🏠 Menu", "menu"]]);

  return { text: lines.join("\n").trimEnd(), reply_markup: keyboard(rows) };
}

export function renderCollection({ catalog, slug, items, total, page = 0, pageSize = 5, publicUrl }) {
  const collection = findCollection(catalog, slug);
  if (!collection) {
    return {
      text: "📚 That collection is no longer in the archive.\n\nTry browsing the others from the menu.",
      reply_markup: keyboard([[["📚 Collections", "act:collections"], ["🏠 Menu", "menu"]]]),
    };
  }

  const intro = [];
  if (collection.creator) intro.push(`👤 Creator: ${collection.creator}`);
  const meta = [];
  if (Number.isFinite(collection.works)) meta.push(`🗂 ${formatCount(collection.works)} works`);
  if (Number.isFinite(collection.views)) meta.push(`👀 ${formatCount(collection.views)} views`);
  if (meta.length) intro.push(meta.join(" · "));
  if (collection.tags?.length) {
    intro.push(`🏷 ${collection.tags.slice(0, 10).map((tag) => `#${tag}`).join(" ")}`);
  }
  if (collection.description) intro.push("", truncate(collection.description, 600));

  const url = collectionUrl(publicUrl, slug);
  const extraRows = url ? [[["🌐 Open collection on site ↗", url]]] : [];

  return renderList({
    catalog,
    title: collection.title ?? collection.name ?? slug,
    emoji: "📚",
    intro,
    items,
    total,
    page,
    pageSize,
    publicUrl,
    extraRows,
  });
}

export function renderCollections({ catalog }) {
  const collections = (catalog?.collections ?? []).slice(0, 10);
  if (!collections.length) {
    return {
      text: "📚 <b>Collections</b>\n\nNo collections yet — themed sets will show up here as the archive grows.",
      reply_markup: keyboard([[["🏠 Menu", "menu"]]]),
    };
  }

  const lines = ["📚 <b>Collections</b>", "", "Pick a set to open its works 👇", ""];
  collections.forEach((collection, index) => {
    const title = collection.title ?? collection.name ?? collection.slug;
    const meta = [`${formatCount(collection.works ?? 0)} works`];
    if (collection.views) meta.push(`👀 ${formatCount(collection.views)}`);
    lines.push(`<b>${index + 1}. ${escapeHtml(title)}</b> · ${meta.join(" · ")}`);
  });

  const rows = chunk(
    collections.map((collection) => [
      `📚 ${truncate(collection.title ?? collection.slug, 26)}`,
      `c:${collection.slug}`,
    ]),
    2,
  );
  rows.push([["🏠 Menu", "menu"]]);

  return { text: lines.join("\n"), reply_markup: keyboard(rows) };
}

export function renderTags({ catalog }) {
  const tags = (catalog?.popularTags ?? []).slice(0, 20);
  if (!tags.length) {
    return {
      text: "🏷 <b>Tags</b>\n\nNo tags yet — they will show up here as works are added to the archive.",
      reply_markup: keyboard([[["🏠 Menu", "menu"]]]),
    };
  }

  const lines = [
    "🏷 <b>Browse by tag</b>",
    `📊 ${tags.length} popular tags in the archive`,
    "",
    "Pick a vibe below and I'll show you matching works 👇",
    "",
    tags.map((tag) => `#${escapeHtml(tag)}`).join(" · "),
  ];

  const rows = chunk(tags.map((tag) => [`🏷 #${truncate(tag, 24)}`, `t:${tag}`]), 2);
  rows.push([["🏠 Menu", "menu"]]);

  return { text: lines.join("\n"), reply_markup: keyboard(rows) };
}

export function renderCreators({ catalog }) {
  const creators = (catalog?.creators ?? []).slice(0, 8);
  if (!creators.length) {
    return {
      text: "👤 <b>Creators</b>\n\nNo creators yet — they will show up here once works are added.",
      reply_markup: keyboard([[["🏠 Menu", "menu"]]]),
    };
  }

  const lines = ["👤 <b>Creators</b>", "", "Pick a creator to see their works 👇", ""];
  creators.forEach((creator, index) => {
    const name = creator.name ?? "Unknown";
    const meta = [`${formatCount(creator.works ?? 0)} works`, `👀 ${formatCount(creator.views ?? 0)}`];
    lines.push(`<b>${index + 1}. ${escapeHtml(name)}</b> · ${meta.join(" · ")}`);
  });

  const rows = chunk(
    creators.map((creator) => [`👤 ${truncate(creator.name ?? "Unknown", 26)}`, `cr:${creator.slug}`]),
    2,
  );
  rows.push([["🏠 Menu", "menu"]]);

  return { text: lines.join("\n"), reply_markup: keyboard(rows) };
}

export function formatWorkDetail({ catalog, work, publicUrl }) {
  const collections = collectionMap(catalog);
  const url = webUrl(publicUrl, work);
  const cover = workCover(work);
  const photoCount = Array.isArray(work.photos) ? work.photos.length : cover ? 1 : 0;
  const collectionName = work.collectionSlug ? collections.get(work.collectionSlug) : null;

  const lines = [`✨ <b>${workTitle(work)}</b>`, ""];

  if (work.creator) lines.push(`👤 Creator: ${escapeHtml(work.creator)}`);
  if (work.character) lines.push(`🧵 Character: ${escapeHtml(work.character)}`);
  if (collectionName) lines.push(`📚 Collection: ${escapeHtml(collectionName)}`);

  const meta = [];
  const tier = tierLabel(work.tier);
  if (tier) meta.push(`🎚 Tier: ${tier}`);
  if (work.views !== undefined && work.views !== null) {
    meta.push(`👀 ${formatCount(work.views)} views`);
  }
  if (photoCount) meta.push(`🖼 ${photoCount} photo${photoCount === 1 ? "" : "s"}`);
  if (meta.length) lines.push(meta.join(" · "));

  const date = formatDate(work.updatedAt ?? work.addedAt);
  if (date) lines.push(`🗓 Updated ${date}`);

  if (work.tags?.length) {
    lines.push(`🏷 ${work.tags.slice(0, 12).map((tag) => `#${escapeHtml(tag)}`).join(" ")}`);
  }
  if (work.description) {
    lines.push("", `📝 ${escapeHtml(truncate(work.description, 900))}`);
  }
  if (url) {
    lines.push("", `🔗 <a href="${escapeHtml(url)}">Open in Coswaifus</a>`);
  }

  const rows = [];
  if (cover) rows.push([["🖼 Preview", `i:${work.id}`]]);
  if (collectionName && work.collectionSlug) {
    rows.push([[`📚 More from ${truncate(collectionName, 26)}`, `c:${work.collectionSlug}`]]);
  }
  if (url) rows.push([["🌐 Open on Coswaifus ↗", url]]);
  rows.push([["⬅️ Back to results", "back"], ["🏠 Menu", "menu"]]);

  return { text: lines.join("\n"), reply_markup: keyboard(rows) };
}

export function formatPreviewCaption({ catalog, work }) {
  const lines = [`✨ <b>${workTitle(work)}</b>`];
  const who = [];
  if (work.creator) who.push(`👤 ${escapeHtml(work.creator)}`);
  if (work.character) who.push(`🧵 ${escapeHtml(work.character)}`);
  if (who.length) lines.push(who.join(" · "));

  const meta = [];
  if (work.views !== undefined && work.views !== null) {
    meta.push(`👀 ${formatCount(work.views)} views`);
  }
  if (Array.isArray(work.photos) && work.photos.length) {
    meta.push(`🖼 ${work.photos.length} photo${work.photos.length === 1 ? "" : "s"}`);
  }
  if (meta.length) lines.push(meta.join(" · "));
  return lines.join("\n");
}

function premiumRemaining(expiresAt, now = Date.now()) {
  if (expiresAt === null || expiresAt === undefined) return "";
  const ms = Number(expiresAt) - now;
  if (!Number.isFinite(ms) || ms <= 0) return "expired";
  const days = Math.ceil(ms / (24 * 60 * 60 * 1000));
  return `${days} day${days === 1 ? "" : "s"} left`;
}

export function formatStatus({ status, now = Date.now() } = {}) {
  const lines = ["👤 <b>Your status</b>", ""];

  const supporter = status?.supporter;
  if (supporter && (supporter.active || supporter.permanent)) {
    lines.push("☕ <b>Supporter</b> — permanent badge unlocked");
  } else {
    lines.push("☕ Supporter — not active yet");
  }

  const premium = status?.premium;
  if (premium?.active && premium.expiresAt && premium.expiresAt > now) {
    const until = formatDate(premium.expiresAt);
    lines.push(`💎 <b>Premium</b> — active until ${until} (${premiumRemaining(premium.expiresAt, now)})`);
  } else if (premium?.expiresAt) {
    lines.push(`💎 Premium — expired on ${formatDate(premium.expiresAt)}`);
  } else {
    lines.push("💎 Premium — not active");
  }

  const purchases = Array.isArray(status?.purchases) ? status.purchases : [];
  lines.push("", "<b>🧾 Recent purchases</b>");
  if (!purchases.length) {
    lines.push("No purchases yet. Tap ⭐ Premium to see packages.");
  } else {
    for (const order of purchases.slice(0, 5)) {
      const date = formatDate(order.paidAt ?? order.createdAt);
      const crypto = order.method === "crypto";
      const chargeId = crypto
        ? order.paymentId ?? order.invoiceId ?? order.payload
        : order.telegramPaymentChargeId;
      const charge = chargeId ? ` · <code>${escapeHtml(chargeId)}</code>` : "";
      const price = crypto
        ? `crypto${order.priceAmount !== null && order.priceAmount !== undefined ? ` · $${Number(order.priceAmount).toFixed(2)}` : ""}`
        : `${Number(order.stars)} ⭐`;
      lines.push(
        `• ${escapeHtml(order.packageId)} — ${escapeHtml(price)}${date ? ` · ${date}` : ""}${charge}`,
      );
    }
  }

  return lines.join("\n");
}

export function formatStoreMenu({
  packages = [],
  status,
  now = Date.now(),
  crypto = null,
} = {}) {
  const lines = [
    "⭐ <b>Coswaifus Premium</b>",
    "",
    "Support the bot and unlock a badge plus Premium time. Perks are inside this bot only.",
    "",
  ];

  const cryptoPrices = crypto?.prices ?? {};
  const cryptoEnabled = crypto ? Boolean(crypto.enabled) : false;
  const cryptoPackages = Array.isArray(crypto?.packages) ? crypto.packages : [];
  lines.push("⭐ <b>Telegram Stars</b>");
  for (const pkg of packages) {
    lines.push(`<b>${escapeHtml(pkg.title)}</b> — <b>${Number(pkg.stars)}</b> ⭐`);
    lines.push(escapeHtml(pkg.summary));
    lines.push("");
  }

  if (cryptoPackages.length) {
    lines.push("₿ <b>Crypto via NOWPayments</b>");
    if (!cryptoEnabled) lines.push("Crypto checkout is temporarily unavailable.");
    for (const pkg of cryptoPackages) {
      const usd = cryptoPrices[pkg.id];
      const price =
        usd !== undefined && usd !== null && Number.isFinite(Number(usd))
          ? ` — <b>$${Number(usd).toFixed(2)}</b> USD`
          : "";
      lines.push(`<b>${escapeHtml(pkg.title)}</b>${price}`);
      lines.push(escapeHtml(pkg.summary));
    }
    lines.push("");
  }

  if (status) {
    lines.push(formatStatus({ status, now }));
    lines.push("");
  }

  lines.push(
    "Digital goods, delivered in this bot. By paying you agree to <code>/terms</code>.",
    "Need help or a refund? Use <code>/paysupport</code>.",
  );

  return lines.join("\n");
}

export function storeKeyboard(
  packages = [],
  { cryptoPackages = [], cryptoPrices = null } = {},
) {
  const rows = [];
  for (const pkg of packages) {
    rows.push([[`${pkg.title} · ${pkg.stars} ⭐`, `pay:${pkg.id}`]]);
  }
  for (const pkg of cryptoPackages) {
    const usd = cryptoPrices?.[pkg.id];
    const parts = ["Pay with crypto (NOWPayments)"];
    if (pkg.cryptoLabel) parts.push(pkg.cryptoLabel);
    if (usd !== undefined && usd !== null && Number.isFinite(Number(usd))) {
      parts.push(`$${Number(usd).toFixed(2)}`);
    }
    rows.push([[parts.join(" · "), `paycrypto:${pkg.id}`]]);
  }
  rows.push([["📜 Terms", "act:terms"], ["🆘 Support", "act:support"]]);
  rows.push([["🏠 Menu", "menu"]]);
  return keyboard(rows);
}

export function formatCryptoInvoice({
  order,
  package: pkg,
  invoiceUrl,
  priceAmount,
  priceCurrency = "usd",
} = {}) {
  const usd = Number(priceAmount ?? order?.priceAmount ?? 0);
  const lines = [
    "₿ <b>Crypto payment — NOWPayments</b>",
    "",
  ];
  if (pkg) lines.push(`📦 <b>${escapeHtml(pkg.title)}</b>`);
  else if (order?.packageId) lines.push(`📦 <b>${escapeHtml(order.packageId)}</b>`);
  lines.push(`💵 <b>$${usd.toFixed(2)}</b> ${escapeHtml(String(priceCurrency).toUpperCase())}`);
  if (order?.payload) lines.push(`🆔 Order: <code>${escapeHtml(order.payload)}</code>`);
  lines.push(
    "",
    "Tap <b>Pay with crypto ↗</b> to open the hosted NOWPayments page and choose your coin.",
    "Your perk unlocks automatically once the payment is confirmed. Check <code>/status</code> to refresh.",
  );
  return lines.join("\n");
}

export function formatReceipt({ order, package: pkg, status, now = Date.now(), duplicate = false } = {}) {
  const lines = [
    duplicate ? "🧾 <b>Payment already recorded</b>" : "🧾 <b>Payment received — thank you!</b>",
    "",
  ];
  if (pkg) {
    lines.push(`📦 <b>${escapeHtml(pkg.title)}</b>`);
  } else if (order?.packageId) {
    lines.push(`📦 <b>${escapeHtml(order.packageId)}</b>`);
  }
  if (order) {
    if (order.method === "crypto") {
      const usd = Number(order.priceAmount ?? 0);
      lines.push(`💵 <b>$${usd.toFixed(2)}</b> USD via NOWPayments`);
      if (order.payCurrency) {
        const paid = order.actuallyPaid !== null && order.actuallyPaid !== undefined
          ? ` (paid ${Number(order.actuallyPaid)} ${String(order.payCurrency).toUpperCase()})`
          : "";
        lines.push(`🪙 ${escapeHtml(String(order.payCurrency).toUpperCase())}${escapeHtml(paid)}`);
      }
      const reference = order.paymentId ?? order.invoiceId ?? order.payload;
      if (reference) lines.push(`🆔 <code>${escapeHtml(reference)}</code>`);
    } else {
      lines.push(`⭐ <b>${Number(order.stars)}</b> Stars`);
      if (order.telegramPaymentChargeId) {
        lines.push(`🆔 <code>${escapeHtml(order.telegramPaymentChargeId)}</code>`);
      }
    }
  }
  lines.push("");
  if (pkg?.tier === "supporter") {
    lines.push("☕ Your <b>Supporter</b> badge is now permanent.");
  } else if (pkg?.days) {
    const premium = status?.premium;
    if (premium?.expiresAt) {
      lines.push(`💎 <b>Premium</b> is active until ${formatDate(premium.expiresAt)} (${premiumRemaining(premium.expiresAt, now)}).`);
    } else {
      lines.push(`💎 <b>Premium</b> is active for ${pkg.days} days.`);
    }
  }
  lines.push("", "Check <code>/status</code> anytime. Questions? <code>/paysupport</code>.");
  return lines.join("\n");
}

export function formatTerms() {
  return [
    "📜 <b>Terms — purchases</b>",
    "",
    "• <b>Digital goods.</b> Supporter badge and Premium time are digital perks delivered inside this bot only. Nothing is shipped, and no website account is linked yet.",
    "• <b>Payment.</b> Payments are processed by Telegram using Telegram Stars (XTR) or by NOWPayments via a hosted crypto invoice. The bot never sees your card or wallet details.",
    "• <b>Telegram support.</b> Telegram's support team cannot help with purchases made in this bot. Contact the bot owner via <code>/paysupport</code> instead.",
    "• <b>Premium time.</b> Premium packages add their days on top of any time you already have. Supporter is a one-time, permanent badge.",
    "• <b>Refunds.</b> Request a refund through <code>/paysupport</code>. Telegram Stars refunds are issued in the bot; crypto refunds are handled through the NOWPayments dashboard. An approved refund removes or shortens the matching perk.",
    "• <b>Content.</b> The bot is for adults 18+ only. Purchases do not unlock any content outside this bot.",
  ].join("\n");
}

export function formatPaySupport({ supportUsername } = {}) {
  const handle = String(supportUsername ?? "").trim().replace(/^@+/, "");
  const lines = [
    "🆘 <b>Payment support</b>",
    "",
    "Need help with a purchase, a missing badge, or a refund?",
  ];
  if (handle) {
    lines.push(`Contact the bot owner: @${escapeHtml(handle)}`);
  } else {
    lines.push("Contact the bot owner to resolve it — the owner will follow up in this chat.");
  }
  lines.push(
    "",
    "Have your Telegram payment charge id or NOWPayments order/payment id ready — it is shown on your receipt and in <code>/status</code>.",
    "• Telegram Stars payments are processed by Telegram; crypto payments use a hosted NOWPayments invoice.",
    "• Telegram support cannot help with purchases made in this bot.",
    "• Stars refunds are handled here through the bot owner; crypto refunds are handled in the NOWPayments dashboard.",
  );
  return lines.join("\n");
}

export function formatPaymentFailed(reason) {
  return [
    "⚠️ <b>Payment could not be completed</b>",
    "",
    escapeHtml(reason ?? "Something went wrong while processing the payment."),
    "",
    "If Stars were deducted, contact <code>/paysupport</code> with your charge id.",
  ].join("\n");
}

export function formatAdminOnly() {
  return "🔒 This command is for the bot owner only.";
}

export function formatStats(stats) {
  const lines = [
    "📊 <b>Payment stats</b>",
    "",
    `✅ Paid transactions: <b>${Number(stats?.paidCount ?? 0)}</b>`,
    `⭐ Total Stars: <b>${Number(stats?.totalStars ?? 0)}</b>`,
    `↩️ Refunds: <b>${Number(stats?.refundCount ?? 0)}</b> (${Number(stats?.refundStars ?? 0)} ⭐)`,
    `⏳ Pending Stars orders: <b>${Number(stats?.pendingCount ?? 0)}</b>`,
  ];
  const entries = Object.entries(stats?.byPackage ?? {});
  if (entries.length) {
    lines.push("", "<b>Per package (Stars)</b>");
    for (const [id, entry] of entries) {
      lines.push(
        `• ${escapeHtml(id)}: ${Number(entry.count ?? 0)} paid · ${Number(entry.stars ?? 0)} ⭐ · ${Number(entry.refundCount ?? 0)} refunded`,
      );
    }
  }
  const crypto = stats?.crypto;
  if (crypto) {
    lines.push("", "<b>₿ Crypto (NOWPayments)</b>");
    lines.push(`✅ Paid crypto orders: <b>${Number(crypto.paidCount ?? 0)}</b>`);
    lines.push(`💵 Crypto volume: <b>$${Number(crypto.totalUsd ?? 0).toFixed(2)}</b> USD`);
    lines.push(`⏳ Pending crypto orders: <b>${Number(crypto.pendingCount ?? 0)}</b>`);
    for (const [id, entry] of Object.entries(crypto.byPackage ?? {})) {
      lines.push(
        `• ${escapeHtml(id)}: ${Number(entry.count ?? 0)} paid · $${Number(entry.usd ?? 0).toFixed(2)} USD`,
      );
    }
    lines.push("ℹ️ Crypto refunds are handled in the NOWPayments dashboard.");
  }
  return lines.join("\n");
}

export function formatRefundResult({ order, effect, duplicate = false, package: pkg } = {}) {
  const title = pkg ? pkg.title : order?.packageId ?? "package";
  const lines = [
    duplicate ? "↩️ <b>Refund already recorded</b>" : "↩️ <b>Refund issued</b>",
    "",
    `👤 User: <code>${escapeHtml(order?.userId ?? "")}</code>`,
    `📦 ${escapeHtml(title)} · ${Number(order?.stars ?? 0)} ⭐`,
    `🆔 <code>${escapeHtml(order?.telegramPaymentChargeId ?? "")}</code>`,
  ];
  if (effect === "shortened") lines.push("💎 Premium time was reduced by the package duration.");
  else if (effect === "revoked") lines.push("🚫 The matching perk was revoked.");
  else if (effect === "none") lines.push("ℹ️ No entitlement change was needed.");
  return lines.join("\n");
}
