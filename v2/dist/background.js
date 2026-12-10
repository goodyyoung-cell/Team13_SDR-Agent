// src/lib/store.ts
var chromeBackend = {
  get: (keys) => chrome.storage.local.get(keys),
  set: (items) => chrome.storage.local.set(items),
  remove: (keys) => chrome.storage.local.remove(keys),
  keys: async () => {
    const anyLocal = chrome.storage.local;
    if (typeof anyLocal.getKeys === "function") return anyLocal.getKeys();
    return Object.keys(await chrome.storage.local.get(null));
  }
};
function memoryBackend() {
  const data = /* @__PURE__ */ new Map();
  return {
    async get(keys) {
      const out = {};
      for (const k of keys ?? [...data.keys()]) if (data.has(k)) out[k] = structuredClone(data.get(k));
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) data.set(k, structuredClone(v));
    },
    async remove(keys) {
      keys.forEach((k) => data.delete(k));
    },
    async keys() {
      return [...data.keys()];
    }
  };
}
var backend = typeof chrome !== "undefined" && chrome?.storage?.local ? chromeBackend : memoryBackend();
var key = (c, id) => `${c}:${id}`;
var db = {
  async get(c, id) {
    const k = key(c, id);
    return (await backend.get([k]))[k];
  },
  async list(c, filter) {
    const prefix = `${c}:`;
    const ks = (await backend.keys()).filter((k) => k.startsWith(prefix));
    if (!ks.length) return [];
    const items = Object.values(await backend.get(ks));
    return filter ? items.filter(filter) : items;
  },
  async put(c, item) {
    await backend.set({ [key(c, item.id)]: item });
    return item;
  },
  async putMany(c, items) {
    if (!items.length) return;
    await backend.set(Object.fromEntries(items.map((i) => [key(c, i.id), i])));
  },
  async patch(c, id, patch) {
    const cur = await db.get(c, id);
    if (!cur) return void 0;
    const next = { ...cur, ...patch };
    await backend.set({ [key(c, id)]: next });
    return next;
  },
  async remove(c, ids) {
    await backend.remove(ids.map((id) => key(c, id)));
  },
  async getRaw(k) {
    return (await backend.get([k]))[k];
  },
  async setRaw(k, v) {
    await backend.set({ [k]: v });
  },
  async clearAll(keep = []) {
    const ks = (await backend.keys()).filter((k) => !keep.includes(k));
    await backend.remove(ks);
  },
  async exportAll() {
    const ks = (await backend.keys()).filter((k) => k !== "settings" && !k.startsWith("cache:"));
    return backend.get(ks);
  }
};

// src/background.ts
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => void 0);
  chrome.contextMenus.create({ id: "research-company", title: "SDR \uC5D0\uC774\uC804\uD2B8\uB85C \uC774 \uD68C\uC0AC \uC870\uC0AC", contexts: ["page", "selection"] });
});
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "research-company" || !tab?.id) return;
  chrome.sidePanel.open({ tabId: tab.id }).catch(() => void 0);
  await db.setRaw("ui:capture", { url: tab.url, selection: info.selectionText ?? "", at: Date.now() });
});
