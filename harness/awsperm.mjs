// AWS 권한과 비용 알림 (기획서 3-10, docs/배포.md 8장, docs/하네스.md 49.14). Claude 쪽 사용자(프로필 hodlstrike)로 실제로 불러 본다.
// 금은 재기 전에 정했다:
//  1) 이 프로필이 Claude 쪽 사용자 jclab-game 이다 (ARN 에서 사용자 이름만 꺼낸다. ARN 에는 계정 번호가 있어 찍지 않는다)
//  2) 되는 것: 서울(ap-northeast-2) Lightsail 의 인스턴스 읽기가 된다
//  3) 거절 둘: 서울 밖(us-east-1) Lightsail 읽기, Lightsail 밖의 서비스인 EC2 에 만들기(서울 보안 그룹, --dry-run: 권한만 보고 만들지 않는다)
//     가 모두 권한 거절 (AccessDenied 꼴, UnauthorizedOperation). 오류 글에는 계정 번호가 든 ARN 이 있어 오류 이름만 찍는다
//  4) 비용 알림: 예산 hodlstrike-monthly 가 월 25달러 (기획서 6장의 정한 것 표), 알림이 실제 50, 80, 100% 와 예상 100% (비율) 네 줄,
//     줄마다 받는 사람 1명 이상 (주소는 찍지 않고 수만)
// 계정 번호는 예산을 읽는 데만 쓰고 명령 인자가 아니라 저장소 밖의 임시 파일(권한 600, 바로 지움)로 넘긴다 (CLAUDE.md 9번).
//
//   cd harness && npm run awsperm

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";

const PROFILE = "hodlstrike";
const SEOUL = "ap-northeast-2";
const GOLD = { user: "jclab-game", budget: "hodlstrike-monthly", limit: 25, alerts: ["ACTUAL 50", "ACTUAL 80", "ACTUAL 100", "FORECASTED 100"] };
const out = makeOutDir("awsperm");
const rows = [];
// 줄에 들어가는 값에서도 12자리 숫자와 ARN 은 지운다 (혹시 섞여 들어와도)
const clean = (t) => String(t).replace(/arn:aws:[^\s"']*/g, "[ARN 가림]").replace(/(?<!\d)\d{12}(?!\d)/g, "[가림]");
const row = (name, value, gold, ok) => rows.push({ name, value: clean(value), gold: String(gold), ok });

// aws 를 부른다. 돌려주는 것: { ok, out, code } (code 는 오류 이름만)
function aws(args, region = SEOUL) {
  const r = spawnSync("aws", [...args, "--region", region, "--output", "json"], { env: { ...process.env, AWS_PROFILE: PROFILE, AWS_PAGER: "" }, encoding: "utf8", timeout: 60_000 });
  const code = r.stderr?.match(/An error occurred \(([A-Za-z.]+)\)/)?.[1] ?? (r.status === 0 ? null : r.error ? r.error.code : "알 수 없는 오류");
  return { ok: r.status === 0, out: r.stdout, code };
}
const denied = (c) => /^(AccessDenied|AccessDeniedException|UnauthorizedOperation|UnauthorizedAccess)$/.test(c ?? "");

// 1) 누구인가
{
  const r = aws(["sts", "get-caller-identity", "--query", "Arn"]);
  const user = r.ok ? JSON.parse(r.out).split(":user/")[1] ?? "(사용자가 아님)" : `못 읽음 (${r.code})`;
  row("프로필 hodlstrike 의 사용자", user, GOLD.user, user === GOLD.user);
}

// 2) 되는 것
{
  const r = aws(["lightsail", "get-instances", "--query", "length(instances)"]);
  row("되는 것: 서울 Lightsail 인스턴스 읽기", r.ok ? `됨 (인스턴스 ${r.out.trim()}개)` : `거절 (${r.code})`, "됨", r.ok);
}

// 3) 거절 둘
{
  const r = aws(["lightsail", "get-instances", "--query", "length(instances)"], "us-east-1");
  row("거절 1: 서울 밖(us-east-1) Lightsail 인스턴스 읽기", r.ok ? `됨 (인스턴스 ${r.out.trim()}개)` : `거절 (${r.code})`, "권한 거절", !r.ok && denied(r.code));
}
{
  // EC2 에 무언가 만들기. --dry-run 은 권한만 본다: 권한이 있으면 DryRunOperation, 없으면 UnauthorizedOperation.
  // 인스턴스 만들기(run-instances)는 이미지 id 를 권한보다 먼저 따져 가짜 id 로는 InvalidAMIID.Malformed 에서 멈춘다 (2026-11-08 처음 판).
  // 이 사용자는 이미지를 찾을 권한이 없어 진짜 id 를 얻을 수 없으므로, 입력이 단순해 권한 검사까지 가는 보안 그룹 만들기로 본다
  const r = aws(["ec2", "create-security-group", "--dry-run", "--group-name", "hs-perm-test", "--description", "hodlstrike permission test"]);
  row("거절 2: Lightsail 밖의 서비스, EC2 보안 그룹 만들기 (서울, --dry-run)", r.ok ? "됨 (만들 수 있다)" : `${denied(r.code) ? "거절" : r.code === "DryRunOperation" ? "권한 있음" : "권한 검사 전에 멈춤"} (${r.code})`, "권한 거절", !r.ok && denied(r.code));
  const d = aws(["ec2", "describe-instances", "--dry-run"]);
  row("참고: EC2 인스턴스 읽기 (서울, --dry-run)", d.ok ? "됨" : `${denied(d.code) ? "거절" : "권한 있음"} (${d.code})`, "권한 거절", !d.ok && denied(d.code));
}

// 4) 비용 알림
{
  const id = aws(["sts", "get-caller-identity", "--query", "Account"]);
  const dir = mkdtempSync(join(tmpdir(), "hs-awsperm-"));
  const input = (extra) => {
    const f = join(dir, `in-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(f, JSON.stringify({ AccountId: JSON.parse(id.out), ...extra }), { mode: 0o600 });
    return `file://${f}`;
  };
  try {
    if (!id.ok) throw new Error(`계정을 읽지 못함 (${id.code})`);
    const b = aws(["budgets", "describe-budget", "--cli-input-json", input({ BudgetName: GOLD.budget }), "--query", "Budget.[BudgetLimit.Amount,BudgetLimit.Unit,TimeUnit,BudgetType]"]);
    const [amount, unit, timeUnit, type] = b.ok ? JSON.parse(b.out) : [];
    row(`예산 ${GOLD.budget}`, b.ok ? `${Number(amount)} ${unit}, ${timeUnit}, ${type}` : `못 읽음 (${b.code})`, `${GOLD.limit} USD, MONTHLY, COST`, b.ok && Number(amount) === GOLD.limit && unit === "USD" && timeUnit === "MONTHLY" && type === "COST");
    const n = aws(["budgets", "describe-notifications-for-budget", "--cli-input-json", input({ BudgetName: GOLD.budget }), "--query", "Notifications[].[NotificationType,Threshold,ThresholdType,ComparisonOperator]"]);
    const list = n.ok ? JSON.parse(n.out) : [];
    const got = list.map(([t, th, tt, op]) => ({ key: `${t} ${Number(th)}`, pct: (tt ?? "PERCENTAGE") === "PERCENTAGE", gt: op === "GREATER_THAN" }));
    const subs = [];
    for (const [t, th, tt, op] of list) {
      const s = aws(["budgets", "describe-subscribers-for-notification", "--cli-input-json", input({ BudgetName: GOLD.budget, Notification: { NotificationType: t, Threshold: th, ThresholdType: tt ?? "PERCENTAGE", ComparisonOperator: op } }), "--query", "Subscribers[].SubscriptionType"]);
      subs.push(s.ok ? JSON.parse(s.out) : []);
    }
    const keys = got.map((g) => g.key).sort();
    const same = JSON.stringify(keys) === JSON.stringify([...GOLD.alerts].sort());
    row("비용 알림 줄 (실제, 예상, 비율)", n.ok ? `${keys.join(", ")}${got.every((g) => g.pct && g.gt) ? ", 모두 비율로 넘을 때" : ", 비율이 아닌 줄이 있다"}` : `못 읽음 (${n.code})`, GOLD.alerts.join(", "), same && got.every((g) => g.pct && g.gt));
    row("알림마다 받는 사람 (주소는 찍지 않는다)", subs.map((s) => `${s.length}명 (${[...new Set(s)].join(", ") || "없음"})`).join(", ") || "없음", "줄마다 1명 이상", subs.length === GOLD.alerts.length && subs.every((s) => s.length >= 1));
  } catch (e) {
    row("비용 알림", `못 잼 (${e.message})`, "읽힘", false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), clean(JSON.stringify({ rows }, null, 1)));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
