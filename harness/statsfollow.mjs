// 서버의 1초 기록을 따라 받기 (기획서 5-12, docs/하네스.md 60장). 서버의 기록 파일은 8MB 를 넘으면 .1 로 밀리고 그 앞 것은 버려진다
// (server/src/main.js 의 STATS_MAX). 빈 서버는 한 줄 557바이트라 네 시간쯤 남지만, 방이 여럿이면 줄마다 방의 틱 일이 붙어 한 시간 안에
// 밀려 나갈 수 있다. 그래서 판이 도는 동안 everyMs 마다 새 줄만 받아 이 맥에 쌓는다.
//
// 하는 일: stats.jsonl 이 가리키는 실제 파일 (판 넘기기 배포면 포트마다 다른 파일, server/deploy/switch.sh) 의 이름, inode, 줄 수를 보고
//  - 같은 파일이고 inode 가 같으면 받은 줄 다음부터
//  - 같은 파일 이름인데 inode 가 바뀌었으면 (밀림) .1 의 받은 줄 다음부터 + 새 파일 처음부터
//  - 파일 이름이 바뀌었으면 (판 넘기기 배포) 새 파일 처음부터, 그리고 switches 에 적는다
// 한 번의 ssh 로 머리 줄 (이름, inode, 줄 수) 과 새 줄을 함께 받는다. 끝이 잘린 줄 (쓰는 중) 은 다음에 받는다.
// 서버 주소는 찍지 않는다 (remote.mask, CLAUDE.md 9번).

import { appendFileSync } from "node:fs";

const VAR = "/var/lib/hodlstrike";

export function followStats(remote, { everyMs = 10_000, file = null, onLines = null, local = null } = {}) {
  const st = { name: null, ino: null, got: 0, lines: [], switches: [], rotations: 0, polls: 0, failed: 0, stopped: false };
  const take = (text) => {
    const out = [];
    for (const l of text.split("\n")) {
      if (!l.startsWith("{") || !l.endsWith("}")) continue;
      try {
        out.push(JSON.parse(l));
      } catch {}
    }
    return out;
  };
  async function poll() {
    st.polls += 1;
    if (local) {
      // 이 맥의 서버 (판 맞추기): 파일 하나를 줄 수로 따라간다
      const { readFileSync } = await import("node:fs");
      const all = readFileSync(local, "utf8").split("\n");
      const done = all.slice(0, -1); // 마지막 조각은 쓰는 중일 수 있다
      const fresh = done.slice(st.got);
      st.got = done.length;
      return add(fresh.join("\n"), fresh.length);
    }
    const cmd = `f=$(readlink -f ${VAR}/stats.jsonl); i=$(stat -c %i "$f"); n=$(wc -l < "$f"); echo "HEAD $f $i $n"
if [ "$f" = "${st.name ?? ""}" ] && [ "$i" = "${st.ino ?? ""}" ]; then head -n "$n" "$f" | tail -n +${st.got + 1}
elif [ "$f" = "${st.name ?? ""}" ]; then echo ROT; tail -n +${st.got + 1} "$f.1"; echo ROTEND; head -n "$n" "$f"
else head -n "$n" "$f"; fi`;
    const r = await remote.ssh(cmd, { quiet: true });
    if (r.code !== 0) return (st.failed += 1), [];
    const m = r.out.match(/^HEAD (\S+) (\d+) (\d+)$/m);
    if (!m) return (st.failed += 1), [];
    const [, name, ino, n] = m;
    let body = r.out.slice(r.out.indexOf(m[0]) + m[0].length + 1);
    if (st.name !== null && name !== st.name) st.switches.push({ at: Date.now(), from: st.name.split("/").pop(), to: name.split("/").pop() });
    if (st.name === name && st.ino !== ino) {
      st.rotations += 1;
      body = body.replace(/^ROT\n/, "").replace(/ROTEND\n/, "");
    }
    st.name = name;
    st.ino = ino;
    st.got = Number(n);
    return add(body);
  }
  function add(text) {
    const lines = take(text);
    st.lines.push(...lines);
    if (file && lines.length) appendFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    onLines?.(lines);
    return lines;
  }
  let timer = null;
  let running = null;
  const loop = async () => {
    if (st.stopped) return;
    running = poll().catch(() => (st.failed += 1));
    await running;
    if (!st.stopped) timer = setTimeout(loop, everyMs);
  };
  return {
    st,
    // 처음 한 번: 지금 파일의 끝을 기억만 한다 (지난 줄은 받지 않는다). since 를 주면 그 벽시계 ms 뒤의 줄부터 받는다
    async start({ since = null } = {}) {
      if (local) {
        const { readFileSync } = await import("node:fs");
        const all = readFileSync(local, "utf8").split("\n").slice(0, -1);
        st.got = since == null ? all.length : 0;
        if (since != null) add(all.filter((l) => /"at":(\d+)/.test(l) && Number(l.match(/"at":(\d+)/)[1]) >= since).join("\n"));
      } else {
        const r = await remote.ssh(`f=$(readlink -f ${VAR}/stats.jsonl); echo "HEAD $f $(stat -c %i "$f") $(wc -l < "$f")"`, { quiet: true });
        const m = r.out.match(/^HEAD (\S+) (\d+) (\d+)$/m);
        if (!m) throw new Error("서버의 1초 기록 파일을 찾지 못했다");
        [, st.name, st.ino] = m;
        st.got = Number(m[3]);
        if (since != null) {
          // 지난 줄: .1 과 지금 파일에서 since 뒤 (밀려 나간 것은 없다)
          const old = await remote.ssh(`cat "${st.name}.1" 2>/dev/null; head -n ${st.got} "${st.name}"`, { quiet: true });
          add(
            old.out
              .split("\n")
              .filter((l) => /^\{"at":(\d+)/.test(l) && Number(l.match(/^\{"at":(\d+)/)[1]) >= since)
              .join("\n"),
          );
        }
      }
      timer = setTimeout(loop, everyMs);
    },
    async now() {
      return poll();
    },
    async stop() {
      st.stopped = true;
      clearTimeout(timer);
      await running;
      await poll(); // 마지막 줄들
      return st;
    },
  };
}

// 받은 줄에서 1초 기록 (t: "tick") 의 빠진 곳: 이웃한 두 줄 사이가 1.5초를 넘은 곳
export function gapsOf(ticks) {
  const out = [];
  for (let i = 1; i < ticks.length; i++) if (ticks[i].at - ticks[i - 1].at > 1500) out.push({ at: ticks[i - 1].at, ms: ticks[i].at - ticks[i - 1].at });
  return out;
}
