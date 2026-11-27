// 휴대폰 알림 확인용 테스트 함수
// 사용법: https://<사이트주소>/.netlify/functions/test-alert?key=<TEST_KEY 값>
// TEST_KEY 환경 변수가 없으면 비활성화(404) — 아무나 호출해 알림을 보내지 못하게 함
import { loadConfig, notify, hasChannel } from "../../src/core.mjs";

export default async (req) => {
  const cfg = loadConfig(process.env);
  if (!cfg.testKey) return new Response("Not found", { status: 404 });
  if (new URL(req.url).searchParams.get("key") !== cfg.testKey) return new Response("Forbidden", { status: 403 });
  if (!hasChannel(cfg)) return new Response("전송 채널이 없습니다. BREAKING_WEBHOOK_URL 또는 NTFY_TOPIC 을 설정하세요.", { status: 500 });

  const ok = await notify({
    title: "[속보] 알림 테스트입니다 — 이 문장이 알림창에 보이면 설정 완료",
    desc: "실제 속보가 아닌 테스트 메시지입니다.",
    link: "https://www.yna.co.kr",
    published: null,
  }, cfg, fetch);
  return new Response(ok ? "테스트 알림 전송 완료" : "테스트 알림 전송 실패 (함수 로그 확인)", {
    status: ok ? 200 : 502, headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
};
