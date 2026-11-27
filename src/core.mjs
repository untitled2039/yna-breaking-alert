/**
 * 연합뉴스 속보 알림 핵심 로직 (Netlify 함수와 테스트가 함께 사용)
 *
 *  [감시]  연합뉴스 전체 기사 RSS 조회 (Netlify 예약 함수가 1분마다 호출)
 *  [필터]  제목이 [속보] / [긴급] 으로 시작하는 기사만, 이미 보냈거나 30분 지난 속보는 제외
 *  [전송]  ① 디스코드: 일반 텍스트 → 휴대폰 알림창에 제목이 그대로 표시
 *          ② ntfy(선택): '긴급' 우선순위 푸시 (화면 상단 팝업 + 소리)
 *  [기록]  보낸 속보는 Netlify Blobs 에 저장 → 다음 실행 때 중복 전송 방지
 *
 * 속보는 '빠르고 정확한 원문 제목'이 목적이라 LLM 요약을 거치지 않는다.
 * 저장소(store)·네트워크(fetchImpl)·시계(now)를 밖에서 주입받아, Netlify 없이도 테스트할 수 있다.
 */

const UA = "Mozilla/5.0 (YnaBreakingAlert/1.0)";
const FUNCTION_BUDGET_MS = 22_000; // 예약 함수 실행 한도 30초 안에서 여유를 두고 마무리

// ─────────────────────────────── 설정 ───────────────────────────────

export function loadConfig(env = {}) {
  const keywords = (env.BREAKING_KEYWORDS || "속보,긴급").split(",").map((k) => k.trim()).filter(Boolean);
  return {
    rssUrl: env.BREAKING_RSS_URL || "https://www.yna.co.kr/rss/news.xml",
    maxAgeMinutes: Number(env.BREAKING_MAX_AGE_MINUTES || 30),
    keywords,
    webhookUrl: env.BREAKING_WEBHOOK_URL || env.DISCORD_WEBHOOK_URL || "",
    mention: (env.BREAKING_MENTION || "").toLowerCase(),
    ntfyTopic: env.NTFY_TOPIC || "",
    ntfyServer: (env.NTFY_SERVER || "https://ntfy.sh").replace(/\/+$/, ""),
    ntfyToken: env.NTFY_TOKEN || "",
    testKey: env.TEST_KEY || "",
  };
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const tagRe = (kw) => new RegExp(`^\\s*[\\[<〈【(]\\s*(${kw.map(esc).join("|")})\\s*[\\]>〉】)]\\s*`);
const angleRe = (kw) => new RegExp(`<\\s*(${kw.map(esc).join("|")})\\s*>`, "g");

// ─────────────────────────────── RSS 파싱 (외부 라이브러리 없이) ───────────────────────────────

export function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}

function field(block, tag) {
  const m = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  if (!m) return "";
  return m[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1");
}

function cleanText(raw, keywords) {
  let t = decodeEntities(raw);
  t = t.replace(angleRe(keywords), "[$1]"); // '<속보>' 가 HTML 태그로 지워지지 않도록 먼저 '[속보]' 로
  t = t.replace(/<[^>]+>/g, "");
  return t.replace(/\s+/g, " ").trim();
}

/** RFC 822 형식은 그대로, 시간대 표기가 없는 날짜는 한국 시간(KST)으로 해석 */
export function parseDate(s) {
  if (!s) return null;
  let str = s.trim();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(str)) str = str.replace(" ", "T") + "+09:00";
  const t = Date.parse(str);
  return Number.isNaN(t) ? null : t;
}

export function parseItems(xml, keywords) {
  const items = [];
  for (const block of xml.match(/<item\b[\s\S]*?<\/item>/gi) || []) {
    items.push({
      title: cleanText(field(block, "title"), keywords),
      link: decodeEntities(field(block, "link")).trim(),
      desc: cleanText(field(block, "description"), keywords).slice(0, 200),
      published: parseDate(field(block, "pubDate")),
    });
  }
  return items;
}

export const isBreaking = (title, keywords) => tagRe(keywords).test(title);
export const headline = (title, keywords) => title.replace(tagRe(keywords), "").trim();
const keyOf = (a) => a.link || a.title;

// ─────────────────────────────── 네트워크 ───────────────────────────────

/** 429/5xx/네트워크 오류만 재시도. 요청마다 시간 제한을 둬 함수 실행 한도(30초)를 넘지 않게 한다. */
async function request(fetchImpl, url, init = {}, { retries = 2, timeoutMs = 6000 } = {}) {
  let last;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok) return res;
      last = new Error(`HTTP ${res.status}`);
      if (res.status !== 429 && res.status < 500) throw last; // 4xx 는 재시도해도 소용없음
      const wait = Math.min(Number(res.headers?.get?.("retry-after")) || 1, 3);
      if (attempt < retries) await new Promise((r) => setTimeout(r, wait * 1000));
    } catch (e) {
      if (e === last) throw e;
      last = e;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 1000));
    }
  }
  throw last;
}

export async function fetchRss(cfg, fetchImpl) {
  // fetch 는 gzip 응답을 자동으로 풀어 줌
  const res = await request(fetchImpl, cfg.rssUrl, { headers: { "User-Agent": UA } }, { timeoutMs: 8000 });
  return res.text();
}

// ─────────────────────────────── 전송 ───────────────────────────────

export function discordPayload(a, cfg) {
  // 휴대폰 알림창에는 임베드 내용이 보이지 않으므로 일반 텍스트(content)로 보낸다.
  // 첫 줄 = 알림창 제목, 링크는 <>로 감싸 미리보기 카드가 붙지 않게 한다.
  const lines = [`🚨 [속보] ${headline(a.title, cfg.keywords)}`];
  if (a.desc && a.desc !== a.title) lines.push(a.desc);
  lines.push(`<${a.link}>`);
  let content = lines.join("\n").slice(0, 1900);
  let allowed = { parse: [] };
  if (cfg.mention === "everyone") {
    content = "@everyone " + content;
    allowed = { parse: ["everyone"] };
  }
  return { username: "연합뉴스 속보", content, allowed_mentions: allowed };
}

export function ntfyPayload(a, cfg) {
  // JSON 방식이라 한글 제목도 깨지지 않음. priority 5 = 긴급(화면 상단 팝업 + 소리)
  let message = headline(a.title, cfg.keywords);
  if (a.desc && a.desc !== a.title) message += "\n" + a.desc;
  return { topic: cfg.ntfyTopic, title: "🚨 연합뉴스 속보", message, priority: 5, tags: ["rotating_light"], click: a.link };
}

function channels(cfg) {
  const out = [];
  if (cfg.webhookUrl) out.push(["디스코드", (a, f) => request(f, cfg.webhookUrl, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(discordPayload(a, cfg)),
  })]);
  if (cfg.ntfyTopic) out.push(["ntfy", (a, f) => request(f, cfg.ntfyServer, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(cfg.ntfyToken ? { Authorization: `Bearer ${cfg.ntfyToken}` } : {}) },
    body: JSON.stringify(ntfyPayload(a, cfg)),
  })]);
  return out;
}

export const hasChannel = (cfg) => channels(cfg).length > 0;

/** 하나라도 성공하면 true. 모두 실패하면 false → 기록하지 않고 다음 실행 때 재시도 */
export async function notify(a, cfg, fetchImpl, log = console.log) {
  const results = await Promise.allSettled(channels(cfg).map(([, send]) => send(a, fetchImpl)));
  results.forEach((r, i) => r.status === "rejected" && log(`  ✗ ${channels(cfg)[i][0]} 전송 실패: ${r.reason?.message || r.reason}`));
  return results.some((r) => r.status === "fulfilled");
}

// ─────────────────────────────── 확인 1회 (예약 함수가 1분마다 호출) ───────────────────────────────

/**
 * store: { load(): Promise<state|null>, save(state): Promise<void> }
 * state: { seen: string[] }  — 없으면(null) 첫 실행
 */
export async function checkOnce({ cfg, store, fetchImpl, now = Date.now, log = console.log }) {
  const started = now();
  if (!hasChannel(cfg)) {
    log("전송 채널이 없습니다. 환경 변수 BREAKING_WEBHOOK_URL 또는 NTFY_TOPIC 을 설정하세요.");
    return { sent: 0 };
  }
  const xml = await fetchRss(cfg, fetchImpl);
  const breaking = parseItems(xml, cfg.keywords).filter((a) => isBreaking(a.title, cfg.keywords));
  const state = await store.load();

  if (!state) { // 첫 실행: 지금 올라와 있는 속보는 알림 없이 기록만
    await store.save({ seen: breaking.map(keyOf) });
    log(`첫 실행 — 현재 속보 ${breaking.length}건은 알림 없이 기록, 이후 새 속보부터 알림`);
    return { sent: 0, initialized: true };
  }

  const seen = state.seen || [];
  const cutoff = now() - cfg.maxAgeMinutes * 60_000;
  const fresh = breaking
    .filter((a) => !seen.includes(keyOf(a)))
    .sort((x, y) => (x.published ?? now()) - (y.published ?? now())); // 오래된 것부터

  let sent = 0;
  for (const [i, a] of fresh.entries()) {
    if (now() - started > FUNCTION_BUDGET_MS) { // 실행 한도 임박 → 남은 속보는 다음 실행에서
      log(`  · 시간 제한 임박, 남은 속보 ${fresh.length - i}건은 다음 실행에서 전송`);
      break;
    }
    if (a.published && a.published < cutoff) {
      log(`  · ${cfg.maxAgeMinutes}분 지난 속보는 건너뜀: ${a.title.slice(0, 40)}`);
    } else if (await notify(a, cfg, fetchImpl, log)) {
      const delay = a.published ? Math.round((now() - a.published) / 1000) : 0;
      log(`🚨 전송: ${a.title.slice(0, 50)} (발행 후 ${delay}초)`);
      sent++;
    } else {
      continue; // 모든 채널 실패 → 기록하지 않음 → 다음 실행에서 재시도
    }
    seen.push(keyOf(a));
    await store.save({ seen: seen.slice(-500) }); // 하나 보낼 때마다 저장 (도중에 함수가 끊겨도 중복 방지)
  }
  if (!fresh.length) log(`새 속보 없음 (현재 목록의 속보 ${breaking.length}건)`);
  return { sent };
}
