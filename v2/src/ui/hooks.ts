import { createContext, createElement, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Step } from "../lib/types";
import { readActivePage, type PageInfo } from "./browser";

/** 저장소가 바뀌면 다시 읽는다 (사이드 패널·백그라운드·다른 창에서 바뀐 것도 반영) */
export function useLive<T>(loader: () => Promise<T>, deps: any[] = []): { data: T | undefined; reload: () => void } {
  const [data, setData] = useState<T>();
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const reload = useCallback(() => {
    loaderRef.current().then(setData).catch((e) => console.warn(e));
  }, []);
  useEffect(() => {
    reload();
    let t: any;
    const onChange = () => {
      clearTimeout(t);
      t = setTimeout(reload, 120);
    };
    chrome.storage?.onChanged.addListener(onChange);
    return () => {
      clearTimeout(t);
      chrome.storage?.onChanged.removeListener(onChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, reload };
}

/** 지금 보는 탭. 탭을 바꾸거나 페이지가 바뀌면 다시 읽는다 (Gmail처럼 주소만 바뀌는 페이지 포함) */
export function useActivePage(): { page: PageInfo | null | undefined; reload: () => void } {
  const [page, setPage] = useState<PageInfo | null | undefined>(undefined);
  const timer = useRef<any>(null);
  const reload = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => readActivePage().then(setPage).catch(() => setPage(null)), 250);
  }, []);
  useEffect(() => {
    reload();
    const onAct = () => reload();
    const onUpd = (_id: number, info: chrome.tabs.TabChangeInfo) => (info.status === "complete" || info.url || info.title) && reload();
    const onFocus = (w: number) => w !== chrome.windows.WINDOW_ID_NONE && reload();
    chrome.tabs.onActivated.addListener(onAct);
    chrome.tabs.onUpdated.addListener(onUpd);
    chrome.windows.onFocusChanged.addListener(onFocus);
    return () => {
      clearTimeout(timer.current);
      chrome.tabs.onActivated.removeListener(onAct);
      chrome.tabs.onUpdated.removeListener(onUpd);
      chrome.windows.onFocusChanged.removeListener(onFocus);
    };
  }, [reload]);
  return { page, reload };
}

export interface AgentRunState {
  busy: boolean;
  label: string;
  steps: Step[];
  error?: string;
}

/** 에이전트 실행 하나를 화면에 진행 상황과 함께 보여 준다 */
function useAgentRunState() {
  const [state, setState] = useState<AgentRunState>({ busy: false, label: "", steps: [] });
  const ctrl = useRef<AbortController | null>(null);
  const run = useCallback(async <T,>(label: string, fn: (hooks: { onStep: (s: Step) => void; signal: AbortSignal }) => Promise<T>): Promise<T | undefined> => {
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    setState({ busy: true, label, steps: [] });
    try {
      const out = await fn({ onStep: (s) => setState((p) => ({ ...p, steps: [...p.steps, s] })), signal: c.signal });
      setState((p) => ({ ...p, busy: false }));
      return out;
    } catch (e: any) {
      setState((p) => ({ ...p, busy: false, error: String(e?.message ?? e) }));
      return undefined;
    }
  }, []);
  const cancel = useCallback(() => ctrl.current?.abort(), []);
  const clear = useCallback(() => setState({ busy: false, label: "", steps: [] }), []);
  return { state, run, cancel, clear };
}

export type AgentRun = ReturnType<typeof useAgentRunState>;
const AgentCtx = createContext<AgentRun | null>(null);

/** 패널 전체가 실행 하나를 공유한다. 탭을 옮겨 화면이 바뀌어도 진행 상황이 사라지지 않는다 */
export function AgentProvider({ children }: { children: ReactNode }) {
  const a = useAgentRunState();
  return createElement(AgentCtx.Provider, { value: a }, children);
}

export function useAgent(): AgentRun {
  const a = useContext(AgentCtx);
  if (!a) throw new Error("AgentProvider가 필요합니다");
  return a;
}
