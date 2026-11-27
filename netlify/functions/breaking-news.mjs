// 1분마다 실행되는 Netlify 예약 함수 — 연합뉴스 속보 확인 후 즉시 알림
import { getStore } from "@netlify/blobs";
import { loadConfig, checkOnce } from "../../src/core.mjs";

export default async () => {
  const cfg = loadConfig(process.env);
  // strong: 1분 전 실행이 저장한 기록을 바로 읽기 위해 (기본값 eventual 은 반영까지 최대 60초)
  const blobs = getStore({ name: "breaking-news", consistency: "strong" });
  const store = {
    load: () => blobs.get("state", { type: "json" }),
    save: (state) => blobs.setJSON("state", state),
  };
  try {
    await checkOnce({ cfg, store, fetchImpl: fetch });
  } catch (e) {
    // 연합뉴스 접속 실패 등: 이번 회차만 건너뛰고 1분 뒤 다시 실행됨
    console.log(`✗ 확인 실패, 다음 실행에서 재시도: ${e.message}`);
  }
};

// 실행 간격 (cron, UTC 기준). 크레딧 사용량이 많으면 "*/2 * * * *" (2분마다)로 변경
export const config = { schedule: "* * * * *" };
