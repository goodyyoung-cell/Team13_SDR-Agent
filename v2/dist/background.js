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
function nowIso() {
  return (/* @__PURE__ */ new Date()).toISOString();
}

// src/lib/todo.ts
async function todoCounts(now = /* @__PURE__ */ new Date()) {
  const [pending, calls] = await Promise.all([
    db.list("message", (m) => m.status === "pending_approval"),
    db.list("call", (c) => c.status === "scheduled")
  ]);
  const due = calls.filter((c) => new Date(c.due_at) <= now);
  return { pending: pending.length, due: due.length, dueCalls: due };
}

// src/background.ts
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => void 0);
  chrome.contextMenus.create({ id: "capture-lead", title: "SDR \uC5D0\uC774\uC804\uD2B8: \uC774 \uD68C\uC0AC\uB97C \uB9AC\uB4DC\uB85C \uCD94\uAC00", contexts: ["page", "selection", "link"] });
  chrome.alarms.create("tick", { periodInMinutes: 1 });
  refresh();
});
chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create("tick", { periodInMinutes: 1 });
  refresh();
});
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "tick") refresh();
});
chrome.storage.onChanged.addListener((changes) => {
  if (Object.keys(changes).some((k) => k.startsWith("message:") || k.startsWith("call:"))) updateBadge();
});
async function updateBadge() {
  const { pending, due } = await todoCounts();
  const n = pending + due;
  await chrome.action.setBadgeText({ text: n ? String(n) : "" });
  await chrome.action.setBadgeBackgroundColor({ color: due ? "#DC2626" : "#1E3A5F" });
  await chrome.action.setTitle({ title: `SDR \uC5D0\uC774\uC804\uD2B8 \u2014 \uC2B9\uC778 \uB300\uAE30 ${pending}\uAC74, \uC804\uD654\uD560 \uC2DC\uAC04 ${due}\uAC74` });
}
async function refresh() {
  try {
    const { dueCalls } = await todoCounts();
    for (const c of dueCalls) {
      if (c.notified_at) continue;
      const lead = await db.get("lead", c.lead_id);
      chrome.notifications.create(`call:${c.id}`, {
        type: "basic",
        iconUrl: "icons/icon128.png",
        title: "\uC804\uD654\uD560 \uC2DC\uAC04\uC785\uB2C8\uB2E4",
        message: `${lead?.company_name ?? ""} ${lead?.name ?? ""}\uB2D8 \u2014 \uCCAB \uBA54\uC77C \uD314\uB85C\uC5C5 (\uC218\uC2E0 \uD655\uC778 \xB7 \uBBF8\uD305 \uC2DC\uAE30 \xB7 Compelling Reason)`,
        priority: 2
      });
      await db.patch("call", c.id, { notified_at: nowIso() });
    }
    await updateBadge();
  } catch (e) {
    console.warn("SDR \uC5D0\uC774\uC804\uD2B8 \uD655\uC778 \uC2E4\uD328", e);
  }
}
chrome.notifications.onClicked.addListener(async (id) => {
  if (!id.startsWith("call:")) return;
  await db.setRaw("ui:open", { view: "calls", id: id.slice(5), at: Date.now() });
  const win = await chrome.windows.getLastFocused();
  if (win.id != null) chrome.sidePanel.open({ windowId: win.id }).catch(() => void 0);
});
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "capture-lead" || !tab?.id) return;
  chrome.sidePanel.open({ tabId: tab.id }).catch(() => void 0);
  await db.setRaw("ui:capture", { url: info.linkUrl || tab.url, title: tab.title, selection: info.selectionText ?? "", tabId: tab.id, at: Date.now() });
});
