import test from "node:test";
import assert from "node:assert/strict";
import {
  collectionWorks,
  creatorWorks,
  getWork,
  latestWorks,
  popularWorks,
  searchWorks,
  tagWorks,
  trendingWorks,
} from "../src/search.js";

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
    },
  ],
  collections: [
    { slug: "lunar-ords", title: "Lunar Ords" },
    { slug: "crimson-garden", title: "Crimson Garden" },
  ],
  trending: [
    { id: "crimson-ride", title: "Crimson Ride", creator: "Marco Reyes", character: "Sable", tags: [], collectionSlug: null, views: 99, updatedAt: "2026-12-10T00:00:00Z" },
  ],
};

test("search matches title, creator, character, tags and collection", () => {
  assert.equal(searchWorks(catalog, "AUR").total, 1);
  assert.equal(searchWorks(catalog, "nina").total, 1);
  assert.equal(searchWorks(catalog, "luna").total, 2);
  assert.equal(searchWorks(catalog, "Mira").total, 1);
  assert.equal(searchWorks(catalog, "sunrise").total, 1);
  assert.equal(searchWorks(catalog, "lunar").total, 2);
  assert.equal(searchWorks(catalog, "crimson").total, 1);
});

test("search is case-insensitive and trims whitespace", () => {
  assert.equal(searchWorks(catalog, "  CRIMSON  ").total, 1);
});

test("search paginates", () => {
  const first = searchWorks(catalog, "a", { limit: 2, offset: 0 });
  const second = searchWorks(catalog, "a", { limit: 2, offset: 2 });
  assert.equal(first.total, 3);
  assert.equal(first.items.length, 2);
  assert.equal(second.items.length, 1);
  assert.equal(new Set([...first.items, ...second.items]).size, 3);
});

test("search returns empty for blank query", () => {
  assert.deepEqual(searchWorks(catalog, "   "), {
    items: [],
    total: 0,
    limit: 5,
    offset: 0,
  });
});

test("getWork finds a work by id", () => {
  assert.equal(getWork(catalog, "crimson-ride").title, "Crimson Ride");
  assert.equal(getWork(catalog, "missing"), null);
});

test("latestWorks orders by updatedAt", () => {
  const { items } = latestWorks(catalog, 2);
  assert.deepEqual(items.map((work) => work.id), ["aura-dawn", "crimson-ride"]);
});

test("popularWorks uses trending candidates and sorts by views", () => {
  const { items } = popularWorks(catalog, 5);
  assert.deepEqual(items.map((work) => work.id), ["crimson-ride", "aura-dawn", "moonlit-queue"]);
});

test("trendingWorks prefers the catalog trending list and falls back to views", () => {
  const fromTrending = trendingWorks(catalog, 5);
  assert.deepEqual(fromTrending.items.map((work) => work.id), ["crimson-ride"]);

  const fallback = trendingWorks({ ...catalog, trending: [] }, 2);
  assert.deepEqual(fallback.items.map((work) => work.id), ["crimson-ride", "aura-dawn"]);
  assert.equal(fallback.total, 3);
});

test("collectionWorks filters works by collection slug", () => {
  const result = collectionWorks(catalog, "lunar-ords", 5);
  assert.equal(result.total, 2);
  assert.deepEqual(result.items.map((work) => work.id), ["aura-dawn", "moonlit-queue"]);
});

test("tagWorks matches tags case-insensitively", () => {
  const result = tagWorks(catalog, "#SUNRISE", 5);
  assert.equal(result.total, 1);
  assert.equal(result.items[0].id, "aura-dawn");
});

test("creatorWorks matches the creator name", () => {
  const result = creatorWorks(catalog, "nina vale", 5);
  assert.equal(result.total, 1);
  assert.equal(result.items[0].id, "aura-dawn");
});