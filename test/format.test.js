import test from "node:test";
import assert from "node:assert/strict";
import {
  formatCount,
  formatMenu,
  formatPreviewCaption,
  formatWorkDetail,
  formatWelcome,
  renderCollection,
  renderCollections,
  renderCreators,
  renderList,
  renderSearch,
  renderTags,
  tierLabel,
  workCover,
} from "../src/format.js";

const catalog = {
  works: [
    {
      id: "aura-dawn",
      title: "Aura <Dawn>",
      creator: "Nina Vale",
      character: "Luna",
      tier: "lewd",
      tags: ["sunrise", "fantasy"],
      collectionSlug: "lunar-ords",
      views: 1200,
      updatedAt: "2026-12-20T00:00:00Z",
      coverPhotoId: "p1",
      photos: [{ id: "p1", file: "aura.jpg", url: "/media/aura.jpg" }],
    },
  ],
  collections: [
    {
      slug: "lunar-ords",
      title: "Lunar Ords",
      creator: "Nina Vale",
      works: 1,
      views: 1200,
      tags: ["fantasy"],
    },
  ],
  creators: [{ slug: "nina-vale", name: "Nina Vale", works: 1, views: 1200 }],
  popularTags: ["sunrise", "fantasy"],
  trending: [],
};

test("renderSearch builds results and inline buttons", () => {
  const rendered = renderSearch({
    catalog,
    query: "aura",
    items: catalog.works,
    total: 1,
    page: 0,
    publicUrl: "https://example.test",
  });

  assert.match(rendered.text, /Results for/);
  assert.match(rendered.text, /Aura &lt;Dawn&gt;/);
  assert.match(rendered.text, /1\.2k views/);
  assert.match(rendered.text, /Lewd/);
  assert.match(rendered.text, /#sunrise/);

  const rows = rendered.reply_markup.inline_keyboard;
  assert.equal(rows[0][0].callback_data, "w:aura-dawn");
  const callbacks = rows.flat().map((button) => button.callback_data);
  assert.ok(callbacks.includes("act:random"));
  assert.ok(callbacks.includes("menu"));
});

test("renderSearch adds pagination when results exceed one page", () => {
  const rendered = renderSearch({
    catalog,
    query: "aura",
    items: catalog.works,
    total: 12,
    page: 0,
    pageSize: 5,
    publicUrl: "https://example.test",
  });

  assert.match(rendered.text, /page <b>1\/3<\/b>/);
  const callbacks = rendered.reply_markup.inline_keyboard.flat().map((button) => button.callback_data);
  assert.ok(callbacks.includes("p:1"));
});

test("renderSearch suggests tags when nothing matches", () => {
  const rendered = renderSearch({
    catalog,
    query: "zzz",
    items: [],
    total: 0,
    page: 0,
    publicUrl: "https://example.test",
  });

  assert.match(rendered.text, /No works matched/);
  const callbacks = rendered.reply_markup.inline_keyboard.flat().map((button) => button.callback_data);
  assert.ok(callbacks.includes("t:sunrise"));
  assert.ok(callbacks.includes("menu"));
});

test("renderList renders ranked entries with a menu", () => {
  const rendered = renderList({
    catalog,
    title: "Trending",
    emoji: "🔥",
    intro: ["Hot right now"],
    items: catalog.works,
    total: 1,
    page: 0,
    publicUrl: "https://example.test",
  });

  assert.match(rendered.text, /🔥 <b>Trending<\/b>/);
  assert.match(rendered.text, /Hot right now/);
  const callbacks = rendered.reply_markup.inline_keyboard.flat().map((button) => button.callback_data);
  assert.ok(callbacks.includes("w:aura-dawn"));
  assert.ok(callbacks.includes("menu"));
});

test("formatWorkDetail includes link, stats and preview", () => {
  const rendered = formatWorkDetail({
    catalog,
    work: catalog.works[0],
    publicUrl: "https://example.test/",
  });

  assert.match(rendered.text, /https:\/\/example\.test\/collection\/aura-dawn/);
  assert.match(rendered.text, /Creator: Nina Vale/);
  assert.match(rendered.text, /Collection: Lunar Ords/);
  assert.match(rendered.text, /Tier: 🔥 Lewd/);
  assert.match(rendered.text, /1\.2k views/);
  assert.match(rendered.text, /1 photo/);

  const buttons = rendered.reply_markup.inline_keyboard.flat();
  const callbacks = buttons.map((button) => button.callback_data).filter(Boolean);
  assert.equal(callbacks[0], "i:aura-dawn");
  assert.ok(callbacks.includes("c:lunar-ords"));
  assert.ok(callbacks.includes("back"));
  assert.ok(callbacks.includes("menu"));
  const urls = buttons.map((button) => button.url).filter(Boolean);
  assert.ok(urls.includes("https://example.test/collection/aura-dawn"));
});

test("formatWelcome escapes the user's name", () => {
  const text = formatWelcome("<script>", "https://example.test");
  assert.match(text, /&lt;script&gt;/);
  assert.doesNotMatch(text, /<script>/);
  assert.match(text, /adults 18\+/);
});

test("formatMenu shows archive stats and empty state", () => {
  const withWorks = formatMenu(catalog, "https://example.test");
  assert.match(withWorks, /Coswaifus Assistant/);
  assert.match(withWorks, /1<\/b> works/);

  const empty = formatMenu({ works: [], collections: [], creators: [] }, "https://example.test");
  assert.match(empty, /warming up/);
});

test("renderCollections, renderTags and renderCreators expose choices", () => {
  const collections = renderCollections({ catalog });
  assert.match(collections.text, /Lunar Ords/);
  assert.ok(
    collections.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === "c:lunar-ords"),
  );

  const tags = renderTags({ catalog });
  assert.match(tags.text, /#sunrise/);
  assert.ok(tags.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === "t:sunrise"));

  const creators = renderCreators({ catalog });
  assert.match(creators.text, /Nina Vale/);
  assert.ok(
    creators.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === "cr:nina-vale"),
  );
});

test("renderCollection shows its works and a website link", () => {
  const rendered = renderCollection({
    catalog,
    slug: "lunar-ords",
    items: catalog.works,
    total: 1,
    page: 0,
    publicUrl: "https://example.test",
  });

  assert.match(rendered.text, /Lunar Ords/);
  assert.match(rendered.text, /1 works/);
  const buttons = rendered.reply_markup.inline_keyboard.flat();
  assert.ok(buttons.some((b) => b.callback_data === "w:aura-dawn"));
  assert.ok(buttons.some((b) => b.url === "https://example.test/collection/lunar-ords"));
});

test("helpers format counts, tiers, covers and preview captions", () => {
  assert.equal(formatCount(0), "0");
  assert.equal(formatCount(950), "950");
  assert.equal(formatCount(1200), "1.2k");
  assert.equal(formatCount(2_500_000), "2.5M");
  assert.equal(tierLabel("sinful"), "😈 Sinful");
  assert.equal(tierLabel("unknown"), "");

  assert.equal(workCover({ cover: "/media/a.jpg" }), "/media/a.jpg");
  assert.equal(
    workCover({ photos: [{ id: "b", url: "/media/b.jpg" }, { id: "a", url: "/media/a.jpg" }], coverPhotoId: "a" }),
    "/media/a.jpg",
  );
  assert.equal(workCover({ photos: [{ id: "b", url: "/media/b.jpg" }] }), "/media/b.jpg");
  assert.equal(workCover({}), "");

  const caption = formatPreviewCaption({ catalog, work: catalog.works[0] });
  assert.match(caption, /Aura &lt;Dawn&gt;/);
  assert.match(caption, /Nina Vale/);
  assert.match(caption, /1\.2k views/);
});
