import { useEffect, useState } from "react";
import { makeLLM } from "../agent/llm";
import { resetData } from "../lib/actions";
import { getSettings, saveSettings } from "../lib/store";
import type { Settings as S } from "../lib/types";
import { DartClient } from "../tools/dart";
import { GoogleNewsClient, NaverNewsClient } from "../tools/news";
import { useToast } from "./components";

type Check = { state: "idle" | "busy" | "ok" | "err"; msg?: string };

export function Settings() {
  const toast = useToast();
  const [s, setS] = useState<S | null>(null);
  const [checks, setChecks] = useState<Record<string, Check>>({});
  useEffect(() => {
    getSettings().then(setS);
  }, []);
  if (!s) return null;
  const set = (k: keyof S) => (e: any) => setS({ ...s, [k]: e.target.type === "number" ? Number(e.target.value) : e.target.value });
  const save = async () => {
    await saveSettings(s);
    toast("설정을 저장했습니다");
  };
  const check = async (name: string, fn: () => Promise<string>) => {
    await saveSettings(s);
    setChecks((c) => ({ ...c, [name]: { state: "busy" } }));
    try {
      const msg = await fn();
      setChecks((c) => ({ ...c, [name]: { state: "ok", msg } }));
    } catch (e: any) {
      setChecks((c) => ({ ...c, [name]: { state: "err", msg: String(e?.message ?? e).slice(0, 200) } }));
    }
  };
  const Status = ({ name }: { name: string }) => {
    const c = checks[name];
    if (!c || c.state === "idle") return null;
    return <span className={`check ${c.state}`}>{c.state === "busy" ? "확인 중…" : c.state === "ok" ? `✓ ${c.msg ?? "연결됨"}` : `✗ ${c.msg}`}</span>;
  };
  const pingLLM = (p: "claude" | "gemini") => async () => {
    const llm = makeLLM(s, p);
    const r = await llm.chat("짧게 답하세요.", [{ role: "user", text: "연결 확인입니다. '확인'이라고만 답하세요." }], [], 50);
    return `${llm.model} 응답: ${r.text.slice(0, 20)}`;
  };

  return (
    <div className="view settings">
      <p className="muted small">서버 없이 이 브라우저에서 바로 API를 부릅니다. 키는 이 브라우저(chrome.storage.local)에만 저장되고, 코드·저장소·내보내기 파일에 들어가지 않습니다.</p>

      <section className="card form">
        <h3>AI 모델</h3>
        <label>
          에이전트에 쓸 모델
          <select value={s.provider} onChange={set("provider")}>
            <option value="claude">Claude</option>
            <option value="gemini">Gemini</option>
          </select>
        </label>
        <label>
          Claude API 키
          <input type="password" value={s.anthropic_key} onChange={set("anthropic_key")} placeholder="sk-ant-..." autoComplete="off" />
        </label>
        <label>
          Claude 모델
          <input value={s.anthropic_model} onChange={set("anthropic_model")} />
        </label>
        <div className="row">
          <button className="btn small" disabled={!s.anthropic_key} onClick={() => check("claude", pingLLM("claude"))}>
            Claude 연결 시험
          </button>
          <Status name="claude" />
        </div>
        <label>
          Gemini API 키
          <input type="password" value={s.gemini_key} onChange={set("gemini_key")} autoComplete="off" />
        </label>
        <label>
          Gemini 모델
          <input value={s.gemini_model} onChange={set("gemini_model")} />
        </label>
        <div className="row">
          <button className="btn small" disabled={!s.gemini_key} onClick={() => check("gemini", pingLLM("gemini"))}>
            Gemini 연결 시험
          </button>
          <Status name="gemini" />
        </div>
      </section>

      <section className="card form">
        <h3>리서치 출처</h3>
        <label>
          DART API 키 (opendart.fss.or.kr)
          <input type="password" value={s.dart_key} onChange={set("dart_key")} autoComplete="off" />
        </label>
        <div className="row">
          <button
            className="btn small"
            disabled={!s.dart_key}
            onClick={() =>
              check("dart", async () => {
                const hits = await new DartClient(s.dart_key).searchCompany("삼성전자", 1);
                return hits.length ? `회사 목록 준비됨 (예: ${hits[0].corp_name})` : "회사 목록은 받았지만 결과 없음";
              })
            }
          >
            DART 연결 시험
          </button>
          <Status name="dart" />
        </div>
        <label>
          네이버 검색 API 키 ID (NAVER API HUB)
          <input type="password" value={s.naver_id} onChange={set("naver_id")} autoComplete="off" />
        </label>
        <label>
          네이버 검색 API 키
          <input type="password" value={s.naver_secret} onChange={set("naver_secret")} autoComplete="off" />
        </label>
        <label>
          네이버 API 방식
          <select value={s.naver_api} onChange={set("naver_api")}>
            <option value="hub">NAVER API HUB (2026~)</option>
            <option value="legacy">예전 개발자센터</option>
          </select>
        </label>
        <div className="row">
          <button
            className="btn small"
            disabled={!s.naver_id}
            onClick={() => check("naver", async () => `기사 ${(await new NaverNewsClient(s.naver_id, s.naver_secret, s.naver_api).search("인공지능")).length}건`)}
          >
            네이버 연결 시험
          </button>
          <Status name="naver" />
          <button className="btn small" onClick={() => check("google", async () => `기사 ${(await new GoogleNewsClient().search("인공지능")).length}건 (키 불필요)`)}>
            Google 뉴스 시험
          </button>
          <Status name="google" />
        </div>
      </section>

      <section className="card form">
        <h3>메일·전화</h3>
        <label>
          내 이름 (승인·통화 기록, 콜 스크립트 인사말)
          <input value={s.sdr_name} onChange={set("sdr_name")} placeholder="예: 김영업" />
        </label>
        <label>
          전송자 명칭 (메일 하단, 정보통신망법 표시)
          <input value={s.sender_name} onChange={set("sender_name")} />
        </label>
        <label>
          전송자 연락처
          <input value={s.sender_contact} onChange={set("sender_contact")} placeholder="회신 가능한 이메일 또는 전화" />
        </label>
        <label>
          미팅 예약 링크 (메일 끝 CTA)
          <input value={s.booking_url} onChange={set("booking_url")} placeholder="https://..." />
        </label>
        <div className="row2">
          <label>
            전화까지 (분)
            <input type="number" min={0} value={s.call_delay_minutes} onChange={set("call_delay_minutes")} />
          </label>
          <label>
            전화 시간대 (시, 평일)
            <span className="row">
              <input type="number" min={0} max={23} value={s.call_hours_start} onChange={set("call_hours_start")} /> ~
              <input type="number" min={1} max={24} value={s.call_hours_end} onChange={set("call_hours_end")} />
            </span>
          </label>
        </div>
        <label>
          리서치 최대 단계
          <input type="number" min={4} max={30} value={s.max_steps_research} onChange={set("max_steps_research")} />
        </label>
      </section>

      <div className="row sticky-save">
        <button
          className="btn danger-ghost small"
          onClick={async () => {
            if (!confirm("리드·메일·전화·기록·지침을 모두 지울까요? (설정과 키는 남깁니다)")) return;
            await resetData();
            toast("데이터를 모두 지웠습니다");
          }}
        >
          데이터 초기화
        </button>
        <span className="grow" />
        <button className="btn primary" onClick={save}>
          저장
        </button>
      </div>
    </div>
  );
}
