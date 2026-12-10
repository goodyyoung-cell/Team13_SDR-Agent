import { describe, expect, it } from "vitest";
import { guessCompany, isNewsSite } from "../src/ui/browser";

describe("지금 보는 페이지에서 회사 추정", () => {
  it("사이트 이름을 우선하고 도메인에서 www를 뺀다", () => {
    expect(guessCompany({ url: "https://www.kakaogamescorp.com/game", title: "게임 | 카카오게임즈", siteName: "카카오게임즈" })).toMatchObject({ company: "카카오게임즈", domain: "kakaogamescorp.com", news: false });
    expect(guessCompany({ url: "https://acme.example/about", title: "회사 소개 - (주)에이크미" }).company).toBe("에이크미");
  });
  it("뉴스·포털 페이지는 사이트 이름을 회사명으로 쓰지 않고, 선택한 글을 쓴다", () => {
    expect(isNewsSite("n.news.naver.com")).toBe(true);
    expect(isNewsSite("zdnet.co.kr")).toBe(true);
    expect(isNewsSite("samsungsem.com")).toBe(false);
    expect(guessCompany({ url: "https://www.hankyung.com/article/1", title: "기사 | 한국경제", siteName: "한국경제" })).toEqual({ company: "", domain: "", news: true });
    expect(guessCompany({ url: "https://n.news.naver.com/a/1", title: "기사", selection: "삼성전기㈜" }).company).toBe("삼성전기");
  });
});
