#!/bin/bash
# 멈춤 없이 판 넘기기 (2026-11-19 감독 지시, 기획서 5-9, docs/배포.md). deploy.mjs 와 되돌리기가 서버에서 부른다.
#   bash switch.sh <판 폴더> [--hard]
# 1) current 를 그 판으로 돌린다  2) 쉬는 포트(8080 / 8081)에 새 판을 띄워 페이지 200 과 방 목록 답을 기다린다
# 3) nginx 의 upstream 을 새 포트로 바꾸고 다시 읽힌다 (nginx 는 열린 연결을 끊지 않고 새 요청만 새 쪽으로 보낸다)
# 4) 지금 판 표시(port 파일, stats.jsonl 가리키기)를 바꾼다  5) 옛 판에 SIGHUP: 붙어 있는 사람이 모두 나가면 스스로 끝난다
# --hard: 일부러 틀린 판 (하네스 deploylive --bad). 지금 포트의 프로세스를 제자리에서 다시 켠다 (옛 배포와 같다)
set -e
REL="$1"
APP=/opt/hodlstrike
VAR=/var/lib/hodlstrike
[ -d "$REL" ] || { echo "판 폴더가 없다"; exit 1; }
cur=$(cat $VAR/port 2>/dev/null || true)
ln -sfn "$REL" $APP/current
sudo install -m 644 "$REL/server/deploy/hodlstrike@.service" /etc/systemd/system/hodlstrike@.service
sudo systemctl daemon-reload
# 처음 한 번: 옛 한 프로세스 서비스(hodlstrike.service, 8080)에서 옮긴다
legacy=0
if systemctl is-active --quiet hodlstrike.service 2>/dev/null; then legacy=1; cur=8080; fi
if [ "$2" = "--hard" ] && [ -n "$cur" ] && [ $legacy = 0 ]; then
  sudo systemctl restart hodlstrike@$cur
  new=$cur
else
  if [ "$cur" = 8080 ]; then new=8081; else new=8080; fi
  # 쉬는 포트에 아직 비우는 중인 옛 판이 있으면 (30분 안에 두 번 배포) 그 판은 끝낸다: 끊긴 사람 수를 알린다
  if systemctl is-active --quiet hodlstrike@$new; then
    left=$(tail -n 1 $VAR/stats-$new.jsonl 2>/dev/null | grep -o '"connected":[0-9]*' | cut -d: -f2)
    echo "비우던 옛 판(포트 $new)을 끝낸다: 붙어 있던 사람 ${left:-0}"
    sudo systemctl stop hodlstrike@$new
  fi
  sudo systemctl start hodlstrike@$new
fi
ok=0
for i in $(seq 1 100); do
  code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$new/ || true)
  [ "$code" = "200" ] && { ok=1; break; }
  sleep 0.2
done
[ $ok = 1 ] || { echo "새 판이 20초 안에 $new 에서 답하지 않았다 (nginx 는 그대로 옛 판)"; sudo journalctl -u hodlstrike@$new -n 20 --no-pager; sudo systemctl stop hodlstrike@$new; exit 1; }
# nginx: upstream 을 새 포트로. 틀리면 되돌린다
old_up=$(cat /etc/nginx/hodlstrike-upstream.conf 2>/dev/null || true)
echo "server 127.0.0.1:$new;" | sudo tee /etc/nginx/hodlstrike-upstream.conf >/dev/null
site="$REL/server/deploy/nginx-hodlstrike.conf"
cert=0; sudo test -f /etc/letsencrypt/live/hodlstrike.com/fullchain.pem && cert=1
# 재기 서버 (harness/testserver.mjs): 도메인 없이 80 의 http
if [ -f $VAR/test-server ]; then site="$REL/server/deploy/nginx-test.conf"; cert=1; sudo rm -f /etc/nginx/sites-enabled/default; fi
if [ $cert = 1 ] && ! cmp -s "$site" /etc/nginx/sites-enabled/hodlstrike; then
  sudo cp -a /etc/nginx/sites-enabled/hodlstrike /tmp/hs-nginx-old 2>/dev/null || true
  sudo install -m 644 "$site" /etc/nginx/sites-enabled/hodlstrike
  echo "nginx 설정을 바꿨다"
fi
if ! sudo nginx -t -q; then
  [ -f /tmp/hs-nginx-old ] && sudo mv /tmp/hs-nginx-old /etc/nginx/sites-enabled/hodlstrike
  if [ -n "$old_up" ]; then echo "$old_up" | sudo tee /etc/nginx/hodlstrike-upstream.conf >/dev/null; fi
  [ "$new" != "$cur" ] && sudo systemctl stop hodlstrike@$new
  echo "nginx -t 를 지나지 못해 되돌렸다"; exit 1
fi
sudo rm -f /tmp/hs-nginx-old
sudo systemctl reload nginx
# 처음 한 번 옮기기: 옛 서비스는 비우고 끝내기를 모른다. 붙어 있는 사람이 나갈 때까지 길어야 60초 기다렸다 끄고, 그 기록 파일을 옮긴 뒤
# stats.jsonl 이 새 판을 가리키게 한다 (옛 프로세스가 가리키기를 따라 새 판의 기록에 쓰지 않게)
if [ $legacy = 1 ]; then
  for i in $(seq 1 60); do
    c=$(tail -n 1 $VAR/stats.jsonl 2>/dev/null | grep -o '"connected":[0-9]*' | cut -d: -f2)
    [ "${c:-0}" = 0 ] && break
    sleep 1
  done
  sudo systemctl disable --now --quiet hodlstrike.service
  sudo rm -f /etc/systemd/system/hodlstrike.service
  sudo systemctl daemon-reload
  [ -L $VAR/stats.jsonl ] || sudo mv -f $VAR/stats.jsonl $VAR/stats-legacy.jsonl 2>/dev/null || true
  [ -L $VAR/stats.jsonl.1 ] || sudo mv -f $VAR/stats.jsonl.1 $VAR/stats-legacy.jsonl.1 2>/dev/null || true
  echo "옛 한 프로세스 서비스에서 옮겼다"
fi
echo $new | sudo tee $VAR/port >/dev/null
sudo ln -sfn $VAR/stats-$new.jsonl $VAR/stats.jsonl
sudo ln -sfn $VAR/stats-$new.jsonl.1 $VAR/stats.jsonl.1
sudo systemctl enable --quiet hodlstrike@$new
if [ "$new" != "$cur" ] && [ -n "$cur" ]; then
  if [ $legacy = 1 ]; then
    :
  else
    sudo systemctl disable --quiet hodlstrike@$cur
    sudo systemctl kill -s HUP --kill-who=main hodlstrike@$cur
    echo "옛 판(포트 $cur)은 붙어 있는 사람이 모두 나가면 끝난다"
  fi
fi
echo "지금 판: 포트 $new"
