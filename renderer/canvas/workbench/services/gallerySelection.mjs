import { MATCH_LIMIT, selectionReferences } from "../domain/galleryLists.mjs";
import { favoriteCatalogMetadata } from "./collectionService.mjs";

// Resolve only metadata, in two batched lookups. Don't trust cached titles, prompts or flags.
export async function resolveGalleryList(service, projectId, references) {
  const refs = selectionReferences(projectId, references);
  const results = refs.filter(ref => ref.origin === "project-result").map(({ projectId, resultId }) => ({ projectId, resultId }));
  const favorites = refs.filter(ref => ref.origin === "favorite").map(ref => ref.id);
  const [rows, stars] = await Promise.all([
    results.length ? service.getProjectResultMetadataByIds(results) : [],
    favorites.length ? service.getFavoriteMetadataByIds(favorites) : []
  ]);
  if (rows?.length !== results.length || stars?.length !== favorites.length) throw new Error("读取清单索引失败。");
  const items = [];
  let r = 0, f = 0;
  for (const ref of refs) {
    const favorite = ref.origin === "favorite";
    const record = favorite ? stars[f++] : rows[r++];
    if (!record || record.assetId !== ref.assetId || record.missing) continue;
    if (favorite ? record.id !== ref.id : record.projectId !== projectId || record.resultId !== ref.resultId) continue;
    const item = favorite ? favoriteCatalogMetadata(record) : { ...record, origin: "project-result" };
    if (item.type === "image") items.push(item);
  }
  return { items, skipped: refs.length - items.length };
}

// One page at the catalog's maximum size avoids rescanning the index for every 50 cards.
export async function collectGalleryMatches(service, context, { filter, resultCount, favoriteCount }) {
  if (!["all", "results", "favorites"].includes(filter)) throw new Error("未知的画廊范围。");
  const wantResults = filter !== "favorites";
  const wantFavorites = filter !== "results";
  const total = (wantResults ? resultCount : 0) + (wantFavorites ? favoriteCount : 0);
  if (!Number.isSafeInteger(total) || total < 1 || total > MATCH_LIMIT) {
    throw new Error(`一次最多跨页选择 ${MATCH_LIMIT} 条记录，请缩小筛选范围。`);
  }
  const query = { ...context.galleryQuery, offset: 0, limit: MATCH_LIMIT };
  const [results, favorites] = await Promise.all([
    wantResults ? service.listProjectResults({ ...query, ...(context.currentProjectId ? { projectId: context.currentProjectId } : {}) }) : null,
    wantFavorites ? service.listFavorites(query) : null
  ]);
  function checked(page, expected, origin) {
    if (page?.total !== expected || page.items?.length !== expected || page.nextOffset != null) {
      throw new Error("结果数量已变化，请重新搜索后再跨页全选。");
    }
    return page.items.map(item => ({ ...item, origin }));
  }
  return { items: [
    ...(wantResults ? checked(results, resultCount, "project-result") : []),
    ...(wantFavorites ? checked(favorites, favoriteCount, "favorite") : [])
  ] };
}
