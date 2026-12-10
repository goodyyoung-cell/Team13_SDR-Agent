// 브라우저에 있어서 할 수 있는 일: 지금 보는 탭 읽기, Gmail에서 연 메일 읽기, Gmail 작성창 열기·답장 창에 넣기.

export interface PageInfo {
  tabId: number;
  url: string;
  title: string;
  siteName?: string;
  description?: string;
  selection?: string;
}

/** 패널이 따라가는 탭. 시연·자동 시험에서는 sidepanel.html?tab=<id>로 특정 탭에 고정할 수 있다 */
export async function activeTab(): Promise<chrome.tabs.Tab | undefined> {
  const pinned = Number(new URLSearchParams(location.search).get("tab"));
  if (pinned) return chrome.tabs.get(pinned).catch(() => undefined);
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
          selection: String(window.getSelection() ?? "").trim().slice(0, 500),
        };
      },
    });
    return { tabId: tab.id, url: tab.url, title: tab.title ?? "", ...(res?.result ?? {}) };
  } catch {
    return { tabId: tab.id, url: tab.url, title: tab.title ?? "" };
  }
}

/** 뉴스·포털 페이지는 사이트 이름이 회사명이 아니다. 이때는 담당자가 회사명을 적거나 기사에서 회사명을 선택한다 */
const NEWS_HOSTS =
  /(^|\.)(naver\.com|daum\.net|nate\.com|google\.com|yna\.co\.kr|chosun\.com|joongang\.co\.kr|donga\.com|hani\.co\.kr|khan\.co\.kr|hankyung\.com|mk\.co\.kr|sedaily\.com|edaily\.co\.kr|mt\.co\.kr|etnews\.com|zdnet\.co\.kr|ddaily\.co\.kr|bloter\.net|newsis\.com|news1\.kr|asiae\.co\.kr|fnnews\.com|heraldcorp\.com|inews24\.com|thebell\.co\.kr|venturesquare\.net|platum\.kr|wikipedia\.org|linkedin\.com|youtube\.com)$/;
export const isNewsSite = (host: string) => NEWS_HOSTS.test(host) || /(^|\.)news\./.test(host);

/** 페이지 정보로 회사명·도메인 추정. 사람이 확인하고 고친다 */
export function guessCompany(p: { url: string; title: string; siteName?: string; selection?: string }) {
  let domain = "";
  try {
    domain = new URL(p.url).hostname.replace(/^www\./, "");
  } catch {
    /* 무시 */
  }
  const strip = (x: string) => x.replace(/^(주식회사|\(주\)|㈜)\s*/, "").replace(/\s*(주식회사|\(주\)|㈜)$/, "").trim();
  if (isNewsSite(domain)) {
    // 기사 페이지: 선택한 짧은 글을 회사명으로 쓰고, 도메인은 모른다
    const sel = p.selection?.trim() ?? "";
    return { company: sel.length > 0 && sel.length <= 30 ? strip(sel) : "", domain: "", news: true };
  }
  // 제목은 보통 "페이지 이름 | 회사명" 꼴이다. 일반적인 페이지 이름을 빼고 마지막 조각을 회사명으로 본다
  const parts = (p.title || "")
    .split(/\s[|\-–—·:]\s|\s[|·]\s?|::/)
    .map((x) => x.trim())
    .filter((x) => x && x.length <= 30 && !/^(회사\s*소개|홈|메인|home|main|welcome|about( us)?|공식\s*(홈페이지|사이트))$/i.test(x));
  const company = strip(p.siteName?.trim() || parts[parts.length - 1] || domain.split(".")[0] || "");
  return { company, domain, news: false };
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

/** 열어 둔 Gmail 스레드의 답장 창에 글을 넣는다. 답장 창이 없으면 '답장' 버튼을 눌러 연다. 보내기는 사람이 누른다 */
export async function insertIntoGmailReply(text: string): Promise<boolean> {
  const tab = await activeTab();
  if (!tab?.id || !isGmail(tab.url)) return false;
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [text],
      func: async (t: string) => {
        const visible = (e: HTMLElement) => e.offsetParent !== null;
        const find = () => [...document.querySelectorAll<HTMLElement>('div[g_editable="true"], div[contenteditable="true"][role="textbox"]')].filter(visible).pop();
        let ed = find();
        if (!ed) {
          const btn = [...document.querySelectorAll<HTMLElement>('[role="button"], [role="link"]')].find((b) =>
            /^(답장|Reply)$/i.test((b.getAttribute("data-tooltip") || b.getAttribute("aria-label") || b.innerText || "").trim()),
          );
          btn?.click();
          for (let i = 0; i < 25 && !ed; i++) {
            await new Promise((r) => setTimeout(r, 120));
            ed = find();
          }
        }
        if (!ed) return false;
        ed.focus();
        const ok = document.execCommand("insertText", false, t);
        if (!ok || !ed.innerText.trim()) ed.innerText = t;
        ed.dispatchEvent(new InputEvent("input", { bubbles: true }));
        return true;
      },
    });
    return !!res?.result;
  } catch {
    return false;
  }
}

export async function openTab(url: string) {
  await chrome.tabs.create({ url });
}

/** 지금 탭에서 주소를 연다 (최근 회사 → 그 회사 홈페이지로) */
export async function goTo(url: string) {
  const tab = await activeTab();
  if (tab?.id) await chrome.tabs.update(tab.id, { url });
  else await openTab(url);
}
