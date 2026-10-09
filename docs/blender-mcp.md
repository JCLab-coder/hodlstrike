# Blender MCP 연결

3D 재료를 만들 때 Claude Code 가 Blender 를 직접 조종하도록 Blender Lab 의 공식 MCP 를 연결했다. 2026-10-09 에 설치했다.

## 구성

연결은 세 단계로 이어진다.

```
Claude Code ──(stdio)── blender-mcp 서버 ──(TCP localhost:9876)── Blender 안의 MCP 애드온
```

- **MCP 애드온**: Blender 안에서 9876 포트를 열고, 받은 파이썬 코드를 Blender 에서 실행한다.
- **blender-mcp 서버**: Claude Code 가 띄우는 MCP 서버다. 도구 요청을 애드온에 전달하고, Blender 파이썬 API 문서와 사용자 설명서를 함께 제공한다.
- **Claude Code 등록**: 저장소 루트의 `.mcp.json` 에 프로젝트 범위로 등록했다.

## 사용한 버전과 출처

| 항목 | 값 |
|---|---|
| Blender | 5.2.2 LTS (`/Applications/Blender.app`), 애드온 최소 요구는 5.1 |
| 애드온 | `mcp` 1.0.3 (`mcp-1.0.3.zip`), 관리 Blender Lab, GPL-3.0-or-later |
| MCP 서버 | `blender-mcp` 1.0.3, git 태그 `v1.0.3` (커밋 `2cea8d5`) |
| 안내 페이지 | https://www.blender.org/lab/mcp-server/ |
| 저장소 | https://projects.blender.org/lab/blender_mcp |

애드온 zip 의 SHA-256 은 `a7a9da816192502e5a0a202a396444e266b47d8fc4f74ad4698048bd43040707` 이다.

## 설치한 순서

Blender 설정 폴더는 환경변수 `BLENDER_USER_RESOURCES` 가 가리키는 곳을 쓴다. 아래 명령은 모두 이 변수가 잡힌 셸에서 실행해야 같은 폴더에 들어간다. 애드온은 `$BLENDER_USER_RESOURCES/extensions/user_default/mcp` 에, 설정은 `$BLENDER_USER_RESOURCES/config/userpref.blend` 에 저장된다.

1. 애드온 받기

   ```sh
   curl -LO https://projects.blender.org/lab/blender_mcp/releases/download/v1.0.3/mcp-1.0.3.zip
   ```

2. 애드온 설치하고 켜기 (`-e` 가 켜기)

   ```sh
   /Applications/Blender.app/Contents/MacOS/Blender --command extension install-file -r user_default -e mcp-1.0.3.zip
   ```

3. Blender 의 온라인 접근 허용 켜기. 이 애드온은 Preferences > System 의 Allow Online Access 가 꺼져 있으면 서버를 시작하지 않는다.

   ```sh
   /Applications/Blender.app/Contents/MacOS/Blender --background --python-expr \
     "import bpy; bpy.context.preferences.system.use_online_access=True; bpy.ops.wm.save_userpref()"
   ```

4. Claude Code 에 프로젝트 범위로 등록. 서버는 `uvx` 가 공식 git 저장소의 `mcp` 폴더를 태그로 고정해 받아 실행한다. 따로 설치하는 것은 없고 `uv` 만 있으면 된다.

   ```sh
   claude mcp add --scope project blender -- \
     uvx --from 'git+https://projects.blender.org/lab/blender_mcp.git@v1.0.3#subdirectory=mcp' blender-mcp
   ```

## 쓰는 법

1. Blender 를 켠다. 애드온의 Auto Start 가 기본으로 켜져 있어서, 켜고 1초쯤 뒤에 9876 포트가 열린다. Preferences > Add-ons > MCP 에서 "Server is running" 으로 확인할 수 있다.
2. 이 저장소에서 Claude Code 를 켠다. 처음 한 번은 `.mcp.json` 의 `blender` 서버를 쓸지 묻는데, 승인한다. 승인 전에는 `claude mcp get blender` 에 나오지 않는다.
3. `/mcp` 에서 `blender` 가 connected 인지 본다.

창 없이 쓰려면 Blender 를 백그라운드로 띄워도 된다. 이때는 Auto Start 가 동작하지 않으므로 명령으로 서버를 연다.

```sh
/Applications/Blender.app/Contents/MacOS/Blender --background 파일.blend --online-mode --command blender_mcp
```

## 확인한 것

설치 직후 백그라운드 Blender 에 MCP 클라이언트로 붙어 시험했다.

- 도구 26개가 보였다. (`execute_blender_code`, `get_objects_summary`, `render_viewport_to_path` 등)
- `execute_blender_code` 로 `result = {"version": bpy.app.version_string}` 를 보내 `"5.2.2 LTS"` 를 돌려받았다.

`execute_blender_code` 의 코드는 결과를 `result` 변수에 dict 로 담아야 한다. 문자열을 담으면 오류가 난다.

## 알아 둘 것: 같은 결과인지 보는 법

규칙 6번은 MCP 로 돌려도 `blender -b --python` 으로 돌려도 같은 결과를 요구한다.
상자와 원통만으로 만든 모양(소총, 권총, 저격총, 칼, 섬광탄, 연막탄)은 glb 가 바이트까지 같다.
공(`create_uvsphere`)이 들어간 폭발 수류탄은 `-b` 로 두 번 돌려도 glb 해시가 달랐다 (2026-10-10).
꼭짓점 자리와 재질, 노드는 같고, 공 부분의 삼각형을 적은 차례만 실행마다 다르다. 삼각형 모음은 같아서 모양은 같다.
미리 삼각형으로 나눠 내보내도 차례는 여전히 달랐다. 그래서 이런 모양은 해시가 아니라
"glb 의 JSON 이 같고, 삼각형 모음(꼭짓점 자리, 차례 무시)이 같다"로 같은 결과인지 본다.

## 주의

- 이 서버는 AI 가 만든 파이썬 코드를 Blender 안에서 막는 장치 없이 실행한다. 작업할 `.blend` 는 복사본을 쓰고, 중요한 파일을 연 Blender 에는 붙이지 않는다.
- 9876 포트는 다른 비공식 Blender MCP 애드온들도 기본으로 쓴다. 둘을 함께 깔면 서로 부딪치니 공식 애드온 하나만 둔다. 연결이 안 되면 `lsof -nP -iTCP:9876 -sTCP:LISTEN` 으로 누가 포트를 잡고 있는지 본다.
- 포트를 바꾸려면 애드온 설정의 Port 를 바꾸고, `.mcp.json` 의 `env` 에 `BLENDER_MCP_PORT` 를 같은 값으로 넣는다.
- 버전을 올릴 때는 애드온 zip 과 `.mcp.json` 의 태그를 같은 버전으로 함께 바꾸고, 이 문서의 버전 표도 고친다.
- 이 애드온과 서버는 도구일 뿐 게임에 들어가는 재료가 아니다. 이것으로 만든 3D 재료의 출처와 라이선스는 따로 `docs/출처.md` 에 기록한다.
