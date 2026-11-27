// 실행: npm test  (Node 18+, 외부 패키지·네트워크 필요 없음)
// 연합뉴스 RSS·디스코드·ntfy·Netlify Blobs 를 모두 가짜(mock)로 바꿔 동작을 검증한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  loadConfig, parseItems, isBreaking, headline, parseDate, checkOnce, discordPayload, ntfyPayload,
} from "../src/core.mjs";

const NOW = Date.parse("2026-11-27T03:00:00Z"); // 12:00 KST
const ago = (min) => new Date(NOW - min * 60_000).toUTCString();
const cfg = loadConfig({ BREAKING_WEBHOOK_URL: "https://discord.test/hook", NTFY_TOPIC: "topic-x" });

function rss(items) {
  return "<rss><channel>" + items.map(([title, id, pub, desc = ""]) =>
    `<item><title><![CDATA[${title}]]></title><link>https://www.yna.co.kr/view/${id}</link>` +
    `<pubDate>${pub}</pubDate><description><![CDATA[${desc}]]></description></item>`).join("") + "</channel></rss>";
}

function env(feedItems, { fail = {} } = {}) {
  const feed = { items: feedItems };
  const sent = [];
  let state = null;
  const store = { load: async () => state && structuredClone(state), save: async (s) => { state = structuredClone(s); } };
  const fetchImpl = async (url, init = {}) => {
    if (url.includes("yna.co.kr")) return new Response(rss(feed.items));
    const kind = url.includes("ntfy") ? "ntfy" : "discord";
    if (fail[kind]) return new Response("busy", { status: 503 });
    sent.push({ kind, body: JSON.parse(init.body) });
    return new Response("ok");
  };
  const logs = [];
  const run = () => checkOnce({ cfg, store, fetchImpl, now: () => NOW, log: (m) => logs.push(m) });
  return { feed, sent, run, logs, fail, getState: () => state };
}

test("제목 말머리 인식", () => {
  const kw = cfg.keywords;
  for (const t of ["[속보] a", "[ 속보 ] a", "(긴급) a", "【속보】 a", "<속보> a"]) assert.ok(isBreaking(t, kw), t);
  for (const t of ["속보 a", "[단독] a", "[1보] a", "a [속보]"]) assert.ok(!isBreaking(t, kw), t);
  assert.equal(headline("[속보] 한은 기준금리 동결", kw), "한은 기준금리 동결");
});

test("RSS 파싱: CDATA·HTML 엔티티·<속보> 태그", () => {
  const xml = "<rss><channel><item><title>&lt;속보&gt; A &amp; B</title><link>x</link>" +
    "<description><![CDATA[<p>본문&quot;인용&quot;</p>]]></description></item></channel></rss>";
  const [a] = parseItems(xml, cfg.keywords);
  assert.equal(a.title, "[속보] A & B");
  assert.equal(a.desc, '본문"인용"');
});

test("날짜: RFC 822 및 시간대 없는 날짜(KST로 해석)", () => {
  assert.equal(parseDate("Fri, 27 Nov 2026 12:00:00 +0900"), NOW);
  assert.equal(parseDate("2026-11-27 12:00:00"), NOW);
  assert.equal(parseDate("이상한 값"), null);
});

test("첫 실행: 기존 속보는 알림 없이 기록만", async () => {
  const e = env([["[속보] 기존 A", "A", ago(5)], ["일반 기사", "B", ago(1)], ["<속보> 기존 C", "C", ago(3)]]);
  const r = await e.run();
  assert.equal(r.initialized, true);
  assert.equal(e.sent.length, 0);
  assert.deepEqual(e.getState().seen, ["https://www.yna.co.kr/view/A", "https://www.yna.co.kr/view/C"]);
});

test("새 속보: 오래된 것부터 전송, 일반 기사·30분 지난 속보 제외, 중복 없음", async () => {
  const e = env([["[속보] 기존 A", "A", ago(5)]]);
  await e.run();
  e.feed.items = [
    ["[속보] 한은, 기준금리 3.0%로 동결", "D", ago(0.3), "한국은행 금통위는 기준금리를 동결했다."],
    ["【속보】 지하철 2호선 운행 중단", "E", ago(0.5)],
    ["[속보] 오래 지난 속보", "F", ago(40)],
    ["속보라는 단어만 있는 기사", "G", ago(0.1)],
    ["[속보] 기존 A", "A", ago(6)],
  ];
  const r = await e.run();
  assert.equal(r.sent, 2);
  const discord = e.sent.filter((s) => s.kind === "discord").map((s) => s.body.content.split("\n")[0]);
  assert.deepEqual(discord, ["🚨 [속보] 지하철 2호선 운행 중단", "🚨 [속보] 한은, 기준금리 3.0%로 동결"]);
  assert.equal(e.sent.filter((s) => s.kind === "ntfy").length, 2);
  assert.ok(e.logs.some((l) => l.includes("30분 지난 속보")));

  const before = e.sent.length;
  await e.run(); // 같은 목록 다시 확인
  assert.equal(e.sent.length, before);
});

test("모든 채널 실패 → 기록하지 않고 다음 실행에서 재전송", async () => {
  const e = env([]);
  await e.run();
  e.feed.items = [["[속보] 재시도 속보", "H", ago(0.2)]];
  e.fail.discord = e.fail.ntfy = true;
  assert.equal((await e.run()).sent, 0);
  assert.ok(!e.getState().seen.includes("https://www.yna.co.kr/view/H"));
  e.fail.discord = e.fail.ntfy = false;
  assert.equal((await e.run()).sent, 1);
  assert.ok(e.getState().seen.includes("https://www.yna.co.kr/view/H"));
});

test("한 채널만 실패 → 다른 채널로 전달되면 기록", async () => {
  const e = env([]);
  await e.run();
  e.feed.items = [["[속보] 디스코드 장애 중", "I", ago(0.2)]];
  e.fail.discord = true;
  assert.equal((await e.run()).sent, 1);
  assert.deepEqual(e.sent.map((s) => s.kind), ["ntfy"]);
});

test("알림창 표시용 메시지 형식", () => {
  const a = { title: "[속보] 제목", desc: "발췌", link: "https://y/1" };
  const d = discordPayload(a, cfg);
  assert.equal(d.content, "🚨 [속보] 제목\n발췌\n<https://y/1>");
  assert.deepEqual(d.allowed_mentions, { parse: [] });
  const m = discordPayload(a, { ...cfg, mention: "everyone" });
  assert.ok(m.content.startsWith("@everyone 🚨"));
  const n = ntfyPayload(a, cfg);
  assert.equal(n.priority, 5);
  assert.equal(n.message, "제목\n발췌");
  assert.equal(n.click, "https://y/1");
});

test("테스트 함수: 키가 없거나 틀리면 거부", async () => {
  const { default: handler } = await import("../netlify/functions/test-alert.mjs");
  delete process.env.TEST_KEY;
  assert.equal((await handler(new Request("https://s/x?key=a"))).status, 404);
  process.env.TEST_KEY = "secret";
  assert.equal((await handler(new Request("https://s/x?key=wrong"))).status, 403);
  delete process.env.TEST_KEY;
});
