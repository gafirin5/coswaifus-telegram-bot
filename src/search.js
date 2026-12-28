export function normalizeText(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
}

export function collectionIndex(catalog) {
  return new Map(
    (catalog?.collections ?? [])
      .filter((collection) => collection?.slug)
      .map((collection) => [collection.slug, collection.title ?? collection.name ?? collection.slug]),
  );
}

export function searchWorks(catalog, query, { limit = 5, offset = 0 } = {}) {
  const needle = normalizeText(query);
  if (!needle) {
    return { items: [], total: 0, limit, offset };
  }

  const collections = collectionIndex(catalog);
  const works = catalog?.works ?? [];

  const items = works.filter((work) => {
    const fields = [
      work.title,
      work.creator,
      work.character,
      work.collectionSlug ? collections.get(work.collectionSlug) ?? "" : "",
      ...(work.tags ?? []),
      work.description,
    ];
    return fields.some((field) => normalizeText(field).includes(needle));
  });

  return {
    items: items.slice(offset, offset + limit),
    total: items.length,
    limit,
    offset,
  };
}

export function getWork(catalog, id) {
  return (catalog?.works ?? []).find((work) => work.id === id) ?? null;
}

export function getCollection(catalog, slug) {
  return (catalog?.collections ?? []).find((collection) => collection?.slug === slug) ?? null;
}

export function getCreator(catalog, slug) {
  return (catalog?.creators ?? []).find((creator) => creator?.slug === slug) ?? null;
}

export function latestWorks(catalog, limit = 5, offset = 0) {
  const works = [...(catalog?.works ?? [])];
  works.sort((a, b) => {
    const aTime = Date.parse(a.updatedAt ?? a.addedAt ?? a.createdAt ?? 0) || 0;
    const bTime = Date.parse(b.updatedAt ?? b.addedAt ?? b.createdAt ?? 0) || 0;
    return bTime - aTime;
  });
  return { items: works.slice(offset, offset + limit), total: works.length, limit, offset };
}

export function popularWorks(catalog, limit = 5, offset = 0) {
  const works = catalog?.works ?? [];
  const byId = new Map(works.map((work) => [work.id, work]));
  const ids = new Set([
    ...(catalog?.trending ?? []).map((candidate) => candidate?.id).filter(Boolean),
    ...works.map((work) => work.id),
  ]);

  const candidates = [...ids]
    .map((id) => byId.get(id))
    .filter(Boolean)
    .sort((a, b) => (b.views ?? 0) - (a.views ?? 0));

  return { items: candidates.slice(offset, offset + limit), total: candidates.length, limit, offset };
}

export function trendingWorks(catalog, limit = 5, offset = 0) {
  const works = catalog?.works ?? [];
  const source = Array.isArray(catalog?.trending) && catalog.trending.length > 0
    ? catalog.trending
    : [...works].sort((a, b) => (b.views ?? 0) - (a.views ?? 0));

  return { items: source.slice(offset, offset + limit), total: source.length, limit, offset };
}

export function collectionWorks(catalog, slug, limit = 5, offset = 0) {
  const items = (catalog?.works ?? []).filter((work) => work.collectionSlug === slug);
  return { items: items.slice(offset, offset + limit), total: items.length, limit, offset };
}

export function tagWorks(catalog, tag, limit = 5, offset = 0) {
  const needle = normalizeText(String(tag ?? "").replace(/^#+/, ""));
  const items = (catalog?.works ?? []).filter((work) =>
    (work.tags ?? []).some((candidate) => normalizeText(candidate).replace(/^#+/, "") === needle),
  );
  return { items: items.slice(offset, offset + limit), total: items.length, limit, offset };
}

export function creatorWorks(catalog, creatorName, limit = 5, offset = 0) {
  const needle = normalizeText(creatorName);
  const items = (catalog?.works ?? []).filter((work) => normalizeText(work.creator) === needle);
  return { items: items.slice(offset, offset + limit), total: items.length, limit, offset };
}
