// 한 달 비용 (기획서 5-10, 3-10, 6장의 상한 월 25달러, docs/하네스.md 58장). Claude 쪽 사용자(프로필 hodlstrike)로 공식 청구와 요금표를 읽는다.
//  1) 공식 청구: Cost Explorer 의 이달 1일부터 오늘까지 실제 비용 (서비스마다) 과 달 끝까지 예상. 부를 때마다 0.01달러가 들어 한 판에 세 번만
//     부른다 (서비스마다 실제, Lightsail 쓰임 종류마다 실제, 예상)
//  2) 공식 요금표: Lightsail get-bundles 의 등급마다 월 가격. 서울의 서버 (운영 hodlstrike-game, 재기 hodlstrike-measure 와 그 밖), 고정 IP,
//     스냅숏, 디스크를 읽어 이달 몫을 셈한다 (Lightsail 은 꺼 둔 서버도 지울 때까지 요금을 받는다. 시간마다 셈하고 등급의 월 가격을 넘지 않는다)
//  3) 비용 알림 50, 80, 100% 는 있다, 없다로만
//  4) 저자가 정할 숫자 표: 재기 서버를 지우는지, 운영 서버의 등급을 바꾸는지에 따른 다음 달 몫 (바꾸지 않는다. 표만)
// 계정 번호, ARN, 주소는 찍지 않는다 (CLAUDE.md 9번): 필요한 칸만 --query 로 받고, 오류는 이름만. 예산을 읽는 데 드는 계정 번호는 인자가
// 아니라 권한 600 의 임시 파일로 넘기고 바로 지운다.
//
//   cd harness && node opscost.mjs

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";

const PROFILE = "hodlstrike";
const SEOUL = "ap-northeast-2";
const GOLD = { limit: 25, budget: "hodlstrike-monthly", alerts: [50, 80, 100] };
const out = makeOutDir("opscost");
const rows = [];
const clean = (t) => String(t).replace(/arn:aws:[^\s"']*/g, "[ARN 가림]").replace(/(?<!\d)\d{12}(?!\d)/g, "[가림]").replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, "[가림]");
const row = (name, value, gold, ok) => rows.push({ name, value: clean(value), gold: String(gold), ok: ok === null ? null : !!ok });
function aws(args, region = SEOUL) {
  const r = spawnSync("aws", [...args, "--region", region, "--output", "json"], { env: { ...process.env, AWS_PROFILE: PROFILE, AWS_PAGER: "" }, encoding: "utf8", timeout: 60_000 });
  const code = r.stderr?.match(/An error occurred \(([A-Za-z.]+)\)/)?.[1] ?? (r.status === 0 ? null : "알 수 없는 오류");
  let json = null;
  try {
    json = r.status === 0 ? JSON.parse(r.stdout) : null;
  } catch {}
  return { ok: r.status === 0, json, code };
}
const usd = (v) => `${Number(v).toFixed(2)}달러`;
const record = { gold: GOLD };

// 날짜 (UTC, 청구의 달은 UTC)
const now = new Date();
const y = now.getUTCFullYear();
const m = now.getUTCMonth();
const monthStart = new Date(Date.UTC(y, m, 1));
const monthEnd = new Date(Date.UTC(y, m + 1, 1));
const day = (d) => d.toISOString().slice(0, 10);
const today = day(now);
const tomorrow = day(new Date(Date.UTC(y, m, now.getUTCDate() + 1)));
const hoursInMonth = (monthEnd - monthStart) / 3.6e6;
record.month = { start: day(monthStart), end: day(monthEnd), today };

// ---------------------------------------------------- 2) 요금표와 서울의 것
const bundles = aws(["lightsail", "get-bundles", "--query", "bundles[?isActive && contains(supportedPlatforms, 'LINUX_UNIX')].{id:bundleId,price:price,cpu:cpuCount,ram:ramSizeInGb,disk:diskSizeInGb,transfer:transferPerMonthInGb}"]);
const price = new Map((bundles.json ?? []).map((b) => [b.id, b]));
const inst = aws(["lightsail", "get-instances", "--query", "instances[].{name:name,state:state.name,bundle:bundleId,created:createdAt}"]);
const ips = aws(["lightsail", "get-static-ips", "--query", "staticIps[].{name:name,attached:isAttached}"]);
const snaps = aws(["lightsail", "get-instance-snapshots", "--query", "instanceSnapshots[].{name:name,size:sizeInGb,created:createdAt}"]);
const disks = aws(["lightsail", "get-disks", "--query", "disks[].{name:name,size:sizeInGb,attached:isAttached,created:createdAt}"]);
record.readOk = { bundles: bundles.ok || bundles.code, instances: inst.ok || inst.code, staticIps: ips.ok || ips.code, snapshots: snaps.ok || snaps.code, disks: disks.ok || disks.code };
// 이달 몫: 등급 월 가격 × 이달 있었던 시간 / 이달 시간 (Lightsail 은 시간마다 셈하고 월 가격을 넘지 않는다). 남은 날까지 그대로 둔다고 본다
const monthShare = (created, monthly) => {
  const from = Math.max(monthStart.getTime(), new Date(created).getTime());
  return (monthly * Math.max(0, monthEnd - from)) / 3.6e6 / hoursInMonth;
};
const items = [];
for (const i of inst.json ?? []) {
  const b = price.get(i.bundle);
  items.push({ kind: "서버", name: i.name, state: i.state, bundle: i.bundle, monthly: b?.price ?? null, thisMonth: b ? monthShare(i.created, b.price) : null, spec: b ? `vCPU ${b.cpu}, ${b.ram}GB` : "?" });
}
// 고정 IP: 서버에 붙어 있으면 공짜, 떨어져 있으면 시간마다 (Lightsail 요금 쪽 설명. 값은 Cost Explorer 의 실제로 본다)
for (const s of ips.json ?? []) items.push({ kind: "고정 IP", name: s.name, state: s.attached ? "붙음" : "떨어짐", monthly: s.attached ? 0 : null, thisMonth: s.attached ? 0 : null });
for (const s of snaps.json ?? []) items.push({ kind: "스냅숏", name: s.name, state: `${s.size}GB`, monthly: null, thisMonth: null });
for (const d of disks.json ?? []) items.push({ kind: "디스크", name: d.name, state: `${d.size}GB${d.attached ? ", 붙음" : ""}`, monthly: null, thisMonth: null });
record.items = items;

// ---------------------------------------------------- 1) 공식 청구 (세 번)
const ce1 = aws(["ce", "get-cost-and-usage", "--time-period", `Start=${day(monthStart)},End=${tomorrow}`, "--granularity", "MONTHLY", "--metrics", "UnblendedCost", "--group-by", "Type=DIMENSION,Key=SERVICE", "--query", "ResultsByTime[].Groups[].{s:Keys[0],v:Metrics.UnblendedCost.Amount,u:Metrics.UnblendedCost.Unit}"], "us-east-1");
const ce2 = aws(["ce", "get-cost-and-usage", "--time-period", `Start=${day(monthStart)},End=${tomorrow}`, "--granularity", "MONTHLY", "--metrics", "UnblendedCost", "UsageQuantity", "--filter", '{"Dimensions":{"Key":"SERVICE","Values":["Amazon Lightsail"]}}', "--group-by", "Type=DIMENSION,Key=USAGE_TYPE", "--query", "ResultsByTime[].Groups[].{t:Keys[0],v:Metrics.UnblendedCost.Amount,q:Metrics.UsageQuantity.Amount}"], "us-east-1");
const ce3 = aws(["ce", "get-cost-forecast", "--time-period", `Start=${today},End=${day(monthEnd)}`, "--metric", "UNBLENDED_COST", "--granularity", "MONTHLY", "--query", "{t:Total.Amount,u:Total.Unit}"], "us-east-1");
const services = (ce1.json ?? []).map((g) => ({ service: g.s, usd: Number(g.v) })).filter((g) => Math.abs(g.usd) >= 0.005).sort((a, b) => b.usd - a.usd);
const actual = (ce1.json ?? []).reduce((a, g) => a + Number(g.v), 0);
const usage = (ce2.json ?? []).map((g) => ({ type: g.t, usd: Number(g.v), qty: Number(g.q) })).sort((a, b) => b.usd - a.usd);
const forecastRest = ce3.ok ? Number(ce3.json.t) : null;
record.bill = { actualToDate: actual, services, lightsailUsage: usage, forecastRest, ceCodes: [ce1.code, ce2.code, ce3.code] };

// ---------------------------------------------------- 3) 비용 알림 (있다, 없다)
const alerts = {};
{
  const id = aws(["sts", "get-caller-identity", "--query", "Account"]);
  const dir = mkdtempSync(join(tmpdir(), "hs-opscost-"));
  try {
    const f = join(dir, "in.json");
    writeFileSync(f, JSON.stringify({ AccountId: id.json, BudgetName: GOLD.budget }), { mode: 0o600 });
    const n = aws(["budgets", "describe-notifications-for-budget", "--cli-input-json", `file://${f}`, "--query", "Notifications[].[NotificationType,Threshold,ThresholdType]"]);
    for (const p of GOLD.alerts) alerts[p] = n.ok ? (n.json ?? []).some(([t, th, tt]) => t === "ACTUAL" && Number(th) === p && (tt ?? "PERCENTAGE") === "PERCENTAGE") : null;
    const b = aws(["budgets", "describe-budget", "--cli-input-json", `file://${f}`, "--query", "Budget.BudgetLimit.Amount"]);
    record.budgetLimit = b.ok ? Number(b.json) : null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
record.alerts = alerts;

// ---------------------------------------------------- 줄
// 요금표 셈 (2026-11-21 고침): 처음에는 지금 있는 서버의 이달 몫만 더해 14.01달러였다. 세금 (이달 실제의 Tax 0.75달러, 약 10%) 과
// 이달 초에 지운 옛 서버의 쓰임 (BundleUsage:1GB 1.55달러) 을 빠뜨려 낮게 보였다. 그래서 '이달 실제 (Cost Explorer) + 남은 시간 × 요금표의
// 시간 값 × (1 + 이달 실제 세율)' 로 셈한다 (금 25달러 그대로)
const priced = items.filter((i) => i.thisMonth != null);
const ourMonth = priced.reduce((a, i) => a + i.thisMonth, 0);
const preTax = services.filter((x) => x.service !== "Tax").reduce((a, x) => a + x.usd, 0);
const taxRate = preTax > 0 ? (services.find((x) => x.service === "Tax")?.usd ?? 0) / preTax : 0;
const restHours = (monthEnd - now) / 3.6e6;
const restByTable = priced.reduce((a, i) => a + ((i.monthly ?? 0) * restHours) / hoursInMonth, 0);
const tableMonth = actual + restByTable * (1 + taxRate);
record.tableMonth = { firstValue: ourMonth, actual, restHours, restByTable, taxRate, total: tableMonth };
const forecastMonth = forecastRest != null ? actual + forecastRest : null;
row("이달 1일부터 오늘까지 실제 청구 (Cost Explorer)", ce1.ok ? `${usd(actual)} (${services.map((s) => `${s.service} ${usd(s.usd)}`).join(", ") || "없음"})` : `못 읽음 (${ce1.code})`, `${GOLD.limit}달러 이하`, ce1.ok && actual <= GOLD.limit);
row("이달 청구 예상 (실제 + Cost Explorer 의 달 끝 예상)", forecastMonth != null ? `${usd(forecastMonth)} (남은 날 예상 ${usd(forecastRest)})` : `못 읽음 (${ce3.code})`, `${GOLD.limit}달러 이하`, forecastMonth != null && forecastMonth <= GOLD.limit);
row("이달 청구 예상 (실제 + 남은 시간 × 공식 요금표 × 세금, 그대로 둔다고 볼 때)", bundles.ok && inst.ok && ce1.ok ? `${usd(tableMonth)} (실제 ${usd(actual)} + 남은 ${restHours.toFixed(0)}시간 ${priced.filter((i) => i.kind === "서버").map((i) => `${i.name} ${i.bundle} ${usd(((i.monthly ?? 0) * restHours) / hoursInMonth)}`).join(", ")}, 세율 ${(taxRate * 100).toFixed(1)}%)` : `못 읽음`, `${GOLD.limit}달러 이하`, bundles.ok && inst.ok && ce1.ok && tableMonth <= GOLD.limit);
for (const p of GOLD.alerts) row(`비용 알림 실제 ${p}%`, alerts[p] == null ? "못 읽음" : alerts[p] ? "있다" : "없다", "있다", alerts[p] === true);
row("예산의 월 상한", record.budgetLimit != null ? usd(record.budgetLimit) : "못 읽음", usd(GOLD.limit), record.budgetLimit === GOLD.limit);

// ---------------------------------------------------- 4) 저자가 정할 숫자 표 (다음 달 한 달 몫, 요금표)
const game = items.find((i) => i.kind === "서버" && i.name === "hodlstrike-game");
const measure = items.find((i) => i.kind === "서버" && i.name === "hodlstrike-measure");
const others = items.filter((i) => i.kind === "서버" && i !== game && i !== measure);
const p = (id) => price.get(id)?.price ?? null;
// 견줄 등급: 지금 (small) 과 바로 위 일반 둘, 계산 전용 둘 (3-11 의 정각 steal 0ms). IPv4 가 없는 ipv6 전용 등급은 뺀다 (IPv4 로 붙는 사람이 못 들어온다)
const pick = [...price.values()].filter((b) => ["small_3_0", "medium_3_0", "large_3_0", "c_large_1_0", "c_xlarge_1_0"].includes(b.id)).sort((a, b) => a.price - b.price);
const otherSum = others.reduce((a, i) => a + (i.monthly ?? 0), 0);
const choices = [];
for (const keepMeasure of [true, false]) {
  for (const b of pick) {
    const total = (b.price + (keepMeasure ? measure?.monthly ?? 0 : 0) + otherSum) * (1 + taxRate);
    choices.push({ 운영등급: `${b.id} (vCPU ${b.cpu}, ${b.ram}GB)`, 운영월: b.price, 재기서버: keepMeasure ? (measure ? `둠 (${measure.bundle})` : "없음") : "지움", 재기월: keepMeasure ? measure?.monthly ?? 0 : 0, 그밖: otherSum, 합: total, 상한안: total <= GOLD.limit });
  }
}
record.choices = choices;
record.rows = rows;
writeFileSync(join(out, "결과.json"), clean(JSON.stringify(record, null, 1)));
console.log(table(["줄", "값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
console.log("\n서울 Lightsail 의 것 (요금표의 월 가격, 이달 몫)");
console.log(table(["종류", "이름", "상태", "등급", "월", "이달 몫"], items.map((i) => [i.kind, i.name, i.state, i.bundle ?? "", i.monthly == null ? "?" : usd(i.monthly), i.thisMonth == null ? "?" : usd(i.thisMonth)])));
console.log("\nLightsail 쓰임 종류마다 이달 실제");
console.log(table(["쓰임 종류", "양", "실제"], usage.map((u) => [u.type, String(Math.round(u.qty * 100) / 100), usd(u.usd)])));
console.log("\n저자가 정할 숫자 표 (다음 달 한 달, 공식 요금표, 바꾸지 않는다)");
console.log(table(["운영 서버 등급", "운영", "재기 서버", "재기", "그 밖 서버", "합 (세금 포함)", "상한 25달러 안"], choices.map((c) => [c.운영등급, usd(c.운영월), c.재기서버, usd(c.재기월), usd(c.그밖), usd(c.합), c.상한안 ? "○" : "×"])));
console.log(`결과: ${relative(ROOT, join(out, "결과.json"))}`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
