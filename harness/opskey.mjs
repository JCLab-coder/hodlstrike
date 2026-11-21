// 운영자 비밀 (기획서 5-10, 상태 화면 /ops). 서버 기계의 저장소 밖 파일(/var/lib/hodlstrike/ops-key, 배포가 처음 한 번 만든다)에만 있다.
// opsKey() 는 그것을 ssh 로 받아 이 프로세스의 환경(HS_OPS_KEY)에만 두고 찍지 않는다 (remote.mask 가 출력에서도 가린다).
// 돌려주는 것: 비밀 (없으면 null). 받은 쪽도 찍지 않는다.

const KEY_FILE = "/var/lib/hodlstrike/ops-key";

export async function opsKey(remote) {
  if (process.env.HS_OPS_KEY) return process.env.HS_OPS_KEY;
  const r = await remote.ssh(`cat ${KEY_FILE} 2>/dev/null`, { quiet: true });
  const key = r.out.trim();
  if (!/^[0-9a-f]{64}$/.test(key)) return null;
  process.env.HS_OPS_KEY = key;
  return key;
}
