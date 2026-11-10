// 판 끝의 결과 화면 (기획서 4-4): 서버의 round 소식이 판 끝(over)이면 이긴 팀, 점수, 사람마다 쓰러뜨린 수와 쓰러진 수를 띄우고, 아니면 숨긴다.
// 이름은 글자로만 넣는다 (textContent). 서버의 결과를 그리기만 한다.

const TEAM_NAME = { wolf: "청랑", tiger: "적호" };

export function showResult(r) {
  const box = document.getElementById("result");
  if (!box) return;
  const f = r?.phase === "over" ? r.final : null;
  box.hidden = !f;
  // 결과 화면이 떠 있는 동안은 쓰러진 글자를 숨긴다 (style.css 의 .result-open)
  document.body.classList.toggle("result-open", !!f);
  if (!f) return;
  const name = (t) => TEAM_NAME[t] ?? t;
  document.getElementById("result-winner").textContent = `${name(f.winner)} 이김`;
  document.getElementById("result-winner").dataset.team = f.winner; // 이긴 팀 색 (style.css, 기획서 4-7)
  document.getElementById("result-score").textContent = `청랑 ${f.score.wolf ?? 0} : ${f.score.tiger ?? 0} 적호`;
  const body = document.querySelector("#result-table tbody");
  // 이긴 팀 먼저, 그 안에서는 쓰러뜨린 수가 많은 차례
  const players = [...(f.players ?? [])].sort((a, b) => (a.team === f.winner ? 0 : 1) - (b.team === f.winner ? 0 : 1) || b.kills - a.kills || a.deaths - b.deaths);
  body.replaceChildren(
    ...players.map((p) => {
      const tr = document.createElement("tr");
      tr.dataset.team = p.team;
      tr.dataset.id = p.id;
      for (const v of [p.name, name(p.team), p.kills, p.deaths]) {
        const td = document.createElement("td");
        td.textContent = String(v);
        tr.appendChild(td);
      }
      return tr;
    }),
  );
}
