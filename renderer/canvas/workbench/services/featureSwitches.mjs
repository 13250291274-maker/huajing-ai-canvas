const FEATURES = ["workbench", "batchPlanner", "workflowRunner", "assetLibrary", "newExporter", "refinementRunner", "compositionEngine"];
const CHILD_FEATURES = FEATURES.slice(1);
const STORAGE_KEY = "jsb.workbench.feature-switches.v1";

function settingsFrom(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new TypeError(`${label} must be an object`);
  }
  const settings = {};
  for (const [feature, enabled] of Object.entries(value)) {
    if (!FEATURES.includes(feature)) throw new TypeError(`Unknown feature: ${feature}`);
    if (typeof enabled !== "boolean") throw new TypeError(`${feature} must be a boolean`);
    settings[feature] = enabled;
  }
  return settings;
}

export function createWorkbenchFeatureSwitches({ storage, defaults } = {}) {
  if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") {
    throw new TypeError("storage must provide getItem and setItem");
  }

  const initial = {
    workbench: true,
    batchPlanner: true,
    workflowRunner: true,
    assetLibrary: true,
    newExporter: true,
    refinementRunner: true,
    compositionEngine: true
  };
  Object.assign(initial, settingsFrom(defaults === undefined ? {} : defaults, "defaults"));
  const stored = storage.getItem(STORAGE_KEY);
  if (stored != null) {
    if (typeof stored !== "string") throw new TypeError("stored feature settings must be a string");
    Object.assign(initial, settingsFrom(JSON.parse(stored), "stored settings"));
  }

  let settings = initial;
  let writeQueue = Promise.resolve();
  const listeners = new Set();
  const active = new Map(FEATURES.map((feature) => [feature, new Set()]));
  const barriers = new Map(FEATURES.map((feature) => [feature, new Set()]));
  let acceptingProducers = true;

  function validateFeature(feature) {
    if (!FEATURES.includes(feature)) throw new TypeError(`Unknown feature: ${feature}`);
  }

  function snapshot() {
    return { ...settings };
  }

  function notify() {
    const value = snapshot();
    for (const listener of listeners) {
      try { listener({ ...value }); } catch {}
    }
  }

  function isEnabled(feature) {
    validateFeature(feature);
    if (!acceptingProducers) return false;
    if (feature === "workbench") {
      return settings.workbench && barriers.get("workbench").size === 0;
    }
    return settings.workbench && settings[feature]
      && barriers.get("workbench").size === 0
      && barriers.get(feature).size === 0;
  }

  function persist(value) {
    const write = writeQueue.then(() => storage.setItem(STORAGE_KEY, JSON.stringify(value)));
    writeQueue = write.catch(() => {});
    return write;
  }

  function addBarrier(feature) {
    let release;
    const promise = new Promise((resolve) => { release = resolve; });
    const barrier = { promise, release };
    barriers.get(feature).add(barrier);
    return barrier;
  }

  function barriersFor(feature) {
    return feature === "workbench"
      ? [...barriers.get("workbench")]
      : [...barriers.get("workbench"), ...barriers.get(feature)];
  }

  async function setEnabled(feature, enabled) {
    validateFeature(feature);
    if (typeof enabled !== "boolean") throw new TypeError(`${feature} must be a boolean`);
    if (!acceptingProducers) throw new Error("Workbench is shutting down.");

    if (settings[feature] !== enabled) {
      settings = { ...settings, [feature]: enabled };
      notify();
    }

    const barrier = enabled ? null : addBarrier(feature);
    const pending = !enabled
      ? (feature === "workbench"
        ? FEATURES.flatMap((name) => [...active.get(name)])
        : [...active.get(feature)])
      : [];
    const write = persist(snapshot());

    if (enabled) {
      await write;
      await Promise.all(barriersFor(feature).map(({ promise }) => promise));
      return snapshot();
    }

    const results = await Promise.allSettled([write, ...pending]);
    barriers.get(feature).delete(barrier);
    barrier.release();
    const failedWrite = results[0];
    if (failedWrite.status === "rejected") throw failedWrite.reason;
    return snapshot();
  }

  function withProducer(feature, asyncWork) {
    validateFeature(feature);
    if (typeof asyncWork !== "function") throw new TypeError("asyncWork must be a function");
    if (!acceptingProducers) return Promise.reject(new Error("Workbench is shutting down."));
    if (!isEnabled(feature)) return Promise.reject(new Error(`${feature} is disabled`));

    const work = Promise.resolve().then(asyncWork);
    active.get(feature).add(work);
    work.then(
      () => active.get(feature).delete(work),
      () => active.get(feature).delete(work)
    );
    return work;
  }

  async function freezeAndDrain() {
    acceptingProducers = false;
    notify();
    await Promise.allSettled([
      ...FEATURES.flatMap((feature) => [...active.get(feature)]),
      writeQueue
    ]);
    return snapshot();
  }

  return {
    getSettings: snapshot,
    isEnabled,
    setEnabled,
    withProducer,
    freezeAndDrain,
    subscribe(listener) {
      if (typeof listener !== "function") throw new TypeError("listener must be a function");
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}
