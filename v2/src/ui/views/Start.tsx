import { useState } from "react";
import { db } from "../../lib/store";
import type { Lead, Settings } from "../../lib/types";
import { goTo } from "../browser";
import { relTime, ScoreBadge, StatusBadge } from "../components";
import { useLive } from "../hooks";
import { CompanyCard } from "./Company";

/** 회사 페이지도 Gmail도 아닐 때: 쓰는 법과 최근 조사한 회사 */
export function StartPanel({ s, onSettings }: { s: Settings; onSettings: () => void }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const { data: leads } = useLive(async () => (await db.list<Lead>("lead")).sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 10));
  const hasKey = s.provider === "claude" ? !!s.anthropic_key : !!s.gemini_key;
  if (openId) return <CompanyCard leadId={openId} onBack={() => setOpenId(null)} />;

  return (
    <div className="view">
      {!hasKey && (
        <div className="card setup">
          <b>시작하려면 API 키가 필요합니다</b>
          <p className="small">서버가 없어서 AI 호출은 이 브라우저에서 바로 합니다. {s.provider === "claude" ? "Claude" : "Gemini"} API 키를 설정에 넣어 주세요. 키는 이 브라우저에만 저장됩니다.</p>
          <button className="btn primary" onClick={onSettings}>
            설정 열기
          </button>
        </div>
      )}

      <div className="card hero">
        <h2>보고 있는 화면에 맞춰 돕습니다</h2>
        <ol className="guide">
          <li>
            <b>고객사 홈페이지나 기사</b>를 열면 → 회사를 조사해 출처 있는 회사 카드와 규칙 점수를 만들고, 첫 메일 초안을 씁니다.
          </li>
          <li>
            초안은 <b>사람이 승인</b>해야 Gmail 작성창으로 넘어갑니다. 보내기는 직접 누릅니다.
          </li>
          <li>
            <b>Gmail에서 고객 답장</b>을 열면 → 분류하고, 수신 거부면 즉시 연락을 멈추고, 질문이면 근거 있는 답변을 답장 창에 넣습니다.
          </li>
        </ol>
        <p className="muted small">서버 없이 이 브라우저 안에서만 동작합니다. 데이터도 이 브라우저에만 저장됩니다.</p>
      </div>

      {!!leads?.length && (
        <>
          <h3 className="section-title">최근 조사한 회사</h3>
          <ul className="lead-list">
            {leads.map((l) => (
              <li key={l.id} onClick={() => (l.company_domain ? goTo(`https://${l.company_domain}`) : setOpenId(l.id))} title={l.company_domain ? "홈페이지를 열면 회사 카드가 나옵니다" : ""}>
                <ScoreBadge score={l.score} />
                <div className="grow">
                  <b>{l.company_name}</b>
                  <div className="muted small">
                    {l.company_domain ?? "도메인 미상"} · {relTime(l.updated_at)}
                  </div>
                </div>
                <StatusBadge status={l.status} />
                <button
                  className="link"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenId(l.id);
                  }}
                >
                  카드
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
