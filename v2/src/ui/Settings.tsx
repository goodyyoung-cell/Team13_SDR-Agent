import { useEffect, useState } from "react";
import { makeLLM } from "../agent/llm";
import { resetData, setLessonStatus } from "../lib/actions";
import { db, getSettings, saveSettings } from "../lib/store";
import type { Lesson, Settings as S } from "../lib/types";
import { DartClient } from "../tools/dart";
import { GoogleNewsClient, NaverNewsClient } from "../tools/news";
import { kstTime, useToast } from "./components";
import { useLive } from "./hooks";

type Check = { state: "idle" | "busy" | "ok" | "err"; msg?: string };

export function Settings({ onClose }: { onClose?: () => void }) {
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
    onClose?.();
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
        <h3>메일</h3>
        <label>
          내 이름 (승인 기록, 콜 스크립트 인사말)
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
        <label>
          리서치 최대 단계
          <input type="number" min={4} max={30} value={s.max_steps_research} onChange={set("max_steps_research")} />
        </label>
      </section>

      <Lessons />

      <div className="row sticky-save">
        <button
          className="btn danger-ghost small"
          onClick={async () => {
            if (!confirm("조사한 회사·메일·기록·지침을 모두 지울까요? (설정과 키는 남깁니다)")) return;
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

/** 배운 작성 지침: 담당자의 수정·반려·대화형 피드백에서 뽑아 다음 초안에 반영한다 */
function Lessons() {
  const { data } = useLive(async () => (await db.list<Lesson>("lesson")).sort((a, b) => b.created_at.localeCompare(a.created_at)));
  const SRC = { edit: "수정에서", reject: "반려에서", chat: "대화에서" };
  return (
    <section className="card form">
      <h3>배운 작성 지침</h3>
      <p className="muted small">초안을 고치거나 반려하거나 "이렇게 고쳐 줘"라고 말하면, 다음 메일에도 통하는 지침을 뽑아 다음 초안부터 반영합니다. 모델을 다시 학습시키지 않으며, 근거 규칙·수신 거부·승인 같은 안전장치가 지침보다 우선합니다.</p>
      {!data?.length && <p className="muted small">아직 배운 지침이 없습니다.</p>}
      <ul className="lessons">
        {data?.map((l) => (
          <li key={l.id} className={l.status}>
            <div className="grow">
              <b>{l.text}</b>
              <div className="muted small">
                {SRC[l.source]} · {kstTime(l.created_at)}
                {l.why && ` · 근거: ${l.why}`}
              </div>
            </div>
            <label className="switch small">
              <input type="checkbox" checked={l.status === "active"} onChange={(e) => setLessonStatus(l.id, e.target.checked ? "active" : "disabled")} /> 사용
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}
