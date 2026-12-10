// 브라우저 안 저장소. 서버·외부 DB 없이 chrome.storage.local에 항목마다 키 하나씩 둔다 ("lead:<id>").
// 항목별 키라서 사이드 패널과 백그라운드가 동시에 다른 항목을 고쳐도 서로 덮어쓰지 않는다.
// 테스트(Node)에서는 같은 인터페이스의 메모리 저장소를 쓴다.

import { DEFAULT_SETTINGS, type Settings } from "./types";

export type Collection = "lead" | "fact" | "message" | "revision" | "call" | "reply" | "handoff" | "lesson" | "run";

interface Backend {
  get(keys: string[] | null): Promise<Record<string, any>>;
  set(items: Record<string, any>): Promise<void>;
  remove(keys: string[]): Promise<void>;
  keys(): Promise<string[]>;
}

const chromeBackend: Backend = {
  get: (keys) => chrome.storage.local.get(keys as any),
  set: (items) => chrome.storage.local.set(items),
  remove: (keys) => chrome.storage.local.remove(keys),
  keys: async () => {
    const anyLocal = chrome.storage.local as any;
    if (typeof anyLocal.getKeys === "function") return anyLocal.getKeys();
    return Object.keys(await chrome.storage.local.get(null));
  },
};

export function memoryBackend(): Backend {
  const data = new Map<string, any>();
  return {
    async get(keys) {
      const out: Record<string, any> = {};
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
    },
  };
}

let backend: Backend =
  typeof chrome !== "undefined" && chrome?.storage?.local ? chromeBackend : memoryBackend();

/** 테스트용: 저장소를 바꿔 끼운다 */
export function useBackend(b: Backend) {
  backend = b;
}

const key = (c: Collection, id: string) => `${c}:${id}`;

export const db = {
  async get<T>(c: Collection, id: string): Promise<T | undefined> {
    const k = key(c, id);
    return (await backend.get([k]))[k];
  },
  async list<T>(c: Collection, filter?: (x: T) => boolean): Promise<T[]> {
    const prefix = `${c}:`;
    const ks = (await backend.keys()).filter((k) => k.startsWith(prefix));
    if (!ks.length) return [];
    const items = Object.values(await backend.get(ks)) as T[];
    return filter ? items.filter(filter) : items;
  },
  async put<T extends { id: string }>(c: Collection, item: T): Promise<T> {
    await backend.set({ [key(c, item.id)]: item });
    return item;
  },
  async putMany<T extends { id: string }>(c: Collection, items: T[]): Promise<void> {
    if (!items.length) return;
    await backend.set(Object.fromEntries(items.map((i) => [key(c, i.id), i])));
  },
  async patch<T>(c: Collection, id: string, patch: Partial<T>): Promise<T | undefined> {
    const cur = await db.get<T>(c, id);
    if (!cur) return undefined;
    const next = { ...cur, ...patch };
    await backend.set({ [key(c, id)]: next });
    return next;
  },
  async remove(c: Collection, ids: string[]): Promise<void> {
    await backend.remove(ids.map((id) => key(c, id)));
  },
  async getRaw<T>(k: string): Promise<T | undefined> {
    return (await backend.get([k]))[k];
  },
  async setRaw(k: string, v: any): Promise<void> {
    await backend.set({ [k]: v });
  },
  async clearAll(keep: string[] = []): Promise<void> {
    const ks = (await backend.keys()).filter((k) => !keep.includes(k));
    await backend.remove(ks);
  },
  async exportAll(): Promise<Record<string, any>> {
    const ks = (await backend.keys()).filter((k) => k !== "settings" && !k.startsWith("cache:"));
    return backend.get(ks);
  },
};

export async function getSettings(): Promise<Settings> {
  const s = await db.getRaw<Partial<Settings>>("settings");
  return { ...DEFAULT_SETTINGS, ...(s ?? {}) };
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await db.setRaw("settings", next);
  return next;
}

export function uid(): string {
  return crypto.randomUUID();
}

export function nowIso(): string {
  return new Date().toISOString();
}
