// 브라우저에 있어서 할 수 있는 일: 지금 보는 탭 읽기, Gmail에서 연 메일 읽기, Gmail 작성창 열기.

export interface PageInfo {
  tabId: number;
  url: string;
  title: string;
  siteName?: string;
  description?: string;
  selection?: string;
}

export async function activeTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

export const isGmail = (url?: string) => !!url && url.startsWith("https://mail.google.com/");

/** 지금 탭의 제목·사이트 이름·설명. 브라우저 내부 페이지(chrome://)는 읽을 수 없다 */
export async function readActivePage(): Promise<PageInfo | null> {
  const tab = await activeTab();
  if (!tab?.id || !tab.url || !/^https?:/.test(tab.url)) return null;
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const meta = (sel: string) => (document.querySelector(sel) as HTMLMetaElement | null)?.content?.trim() || undefined;
        return {
          siteName: meta('meta[property="og:site_name"]') ?? meta('meta[name="application-name"]'),
          description: meta('meta[name="description"]') ?? meta('meta[property="og:description"]'),
          selection: String(window.getSelection() ?? "").slice(0, 500),
        };
      },
    });
    return { tabId: tab.id, url: tab.url, title: tab.title ?? "", ...(res?.result ?? {}) };
  } catch {
    return { tabId: tab.id, url: tab.url, title: tab.title ?? "" };
  }
}

/** 페이지 정보로 회사명·도메인 추정. 사람이 확인하고 고친다 */
export function guessCompany(p: { url: string; title: string; siteName?: string }) {
  let domain = "";
  try {
    domain = new URL(p.url).hostname.replace(/^www\./, "");
  } catch {
    /* 무시 */
  }
  const parts = (p.siteName || p.title || "")
    .split(/\s[|\-–—·:]\s|\s[|·]\s?|::/)
    .map((x) => x.trim())
    .filter((x) => x && x.length <= 30);
  const company = (p.siteName?.trim() || parts.sort((a, b) => a.length - b.length)[0] || domain.split(".")[0] || "").replace(/^(주식회사|\(주\)|㈜)\s*/, "");
  return { company, domain };
}

export interface GmailMail {
  sender?: string;
  senderName?: string;
  subject?: string;
  body: string;
}

/** Gmail에서 열어 둔 메일(스레드의 마지막 메일)을 읽는다. 인용된 이전 메일은 뺀다 */
export async function readOpenGmail(): Promise<GmailMail | null> {
  const tab = await activeTab();
  if (!tab?.id || !isGmail(tab.url)) return null;
  const [res] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      const bodies = [...document.querySelectorAll<HTMLElement>("div.a3s")].filter((e) => e.innerText.trim());
      const last = bodies[bodies.length - 1];
      let body = "";
      if (last) {
        const clone = last.cloneNode(true) as HTMLElement;
        clone.querySelectorAll(".gmail_quote, blockquote").forEach((q) => q.remove());
        body = (clone.innerText || last.innerText).trim();
      }
      const senders = [...document.querySelectorAll<HTMLElement>("span.gD[email]")];
      const s = senders[senders.length - 1];
      return { sender: s?.getAttribute("email") ?? undefined, senderName: s?.innerText, subject: (document.querySelector("h2.hP") as HTMLElement | null)?.innerText, body };
    },
  });
  const r = res?.result as GmailMail | undefined;
  return r && r.body ? r : null;
}

export async function openTab(url: string) {
  await chrome.tabs.create({ url });
}
