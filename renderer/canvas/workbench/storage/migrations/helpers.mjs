export function ensureObjectStore(database, name, options, indexes = []) {
  if (database.objectStoreNames.contains(name)) return;
  const store = database.createObjectStore(name, options);
  for (const [indexName, keyPath, indexOptions] of indexes) {
    store.createIndex(indexName, keyPath, indexOptions || { unique: false });
  }
}

export function refinementJobTimestamp(job) {
  if (typeof job?.updatedAt === "number" && Number.isFinite(job.updatedAt)) return job.updatedAt;
  if (typeof job?.createdAt === "number" && Number.isFinite(job.createdAt)) return job.createdAt;
  return 0;
}
