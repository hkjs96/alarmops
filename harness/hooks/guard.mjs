#!/usr/bin/env node
// PreToolUse 가드. Windows(Git Bash)와 macOS/Linux 모두에서 동작하도록 Node로 작성.
// 종료 코드 2 = 차단(stderr가 Claude에게 전달됨), 0 = 허용.
// 입력을 해석하지 못하면 통과시키지 않고 차단한다(fail-closed).
import { spawnSync } from "node:child_process";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";

// 읽기 전용 서브에이전트 (#294): 에이전트 파일의 frontmatter hook은 클라우드 세션에서 돌지 않았다(#298 댓글).
// settings.json의 이 guard는 서브에이전트 도구 호출에도 돌고 입력에 agent_type이 실리므로, 여기서 같은
// readonly-bash.mjs를 그 프로필로 부른다(#294: security·docs-auditor는 audit, pr-auditor는 mutate). qa-ux는 docs/qa에 결과를 쓰므로 넣지 않는다.
// readonly-bash를 실행하지 못하면 그 에이전트의 Bash는 막는다(fail-closed). 허브·코드 에이전트는 영향 없음.
const READONLY_AGENTS = { "pr-auditor": "mutate", verifier: "verify", security: "audit", "docs-auditor": "audit" };
const READONLY_HOOK = fileURLToPath(new URL("./readonly-bash.mjs", import.meta.url));

const PROD = /(prod|production|운영)/i; // 운영 AWS 프로필·계정 별칭에 맞게 수정
const CUSTOMER = /(cust-|customer-)/i;  // 실고객 SSO 프로필 접두어에 맞게 수정

// main/master 푸시 (#289, #293): `git push`가 나온 위치(앞의 env·time·sudo·경로·괄호·따옴표, 사이의 전역 옵션
// -C x / -c k=v / --git-dir= 허용)부터 **그 줄 끝까지** 문자열에 정규식을 건다. 토큰 파싱도, ; && || | 분할도 없다
// (따옴표 안 구분자로 조각이 갈리는 우회를 막으려고 줄바꿈 \r?\n|\r 으로만 나눈다).
// 앞뒤가 글자·숫자·_·.·/·- 가 아닌 `main`/`master`(main, +main, :main, HEAD:main, 'main', main>x, main;),
// `[refs/]heads/main|master`(HEAD:heads/main), --all, --mirror 면 차단한다. `origin/main`, `fix/remove-main-link`,
// `main-fix`, `main.js` 는 앞뒤 조건으로 통과한다. push 앞의 커밋 메시지는 대상이 아니다.
// 대상이 보이지 않는 형태(bash -c, sh -c, eval, $(, 백틱, xargs)는 같은 줄에 git push와 같이 있으면 차단(fail-closed).
const PUSH_MAIN_AFTER = /(?<![\w./-])(?:main|master)(?![\w/-]|\.\w)/i;
const PUSH_HEADS_AFTER = /(?:^|[\s:+'"=])(?:refs\/)?heads\/(?:main|master)(?![\w\/-]|\.\w)/i;
const PUSH_ALL = /(?:^|\s)--(?:all|mirror)\b/;
const GIT_PUSH = /\bgit(?:\.exe)?["']?((?:\s+(?:-[Cc]\s+\S+|--(?:git-dir|work-tree|namespace|exec-path|super-prefix|config-env)\s+\S+|-\S*))*)\s+["']?push\b([^\r\n]*)$/i; // i: Windows·PowerShell은 Git push도 실행한다(#294 후속 security)
const OPAQUE = /\b(?:bash|sh|zsh|dash)\s+-\w*c\b|\beval\b|\$\(|`|\bxargs\b/;
function pushesToMain(cmd) {
  for (const line of cmd.split(/\r?\n|\r/)) {
    const m = GIT_PUSH.exec(line);
    if (!m) continue;
    if (OPAQUE.test(line)) return true;
    if (PUSH_MAIN_AFTER.test(m[2]) || PUSH_HEADS_AFTER.test(m[2]) || PUSH_ALL.test(m[2])) return true;
  }
  return false;
}

// 강제 푸시 (#294 후속, 12/9): 예전 규칙은 대소문자 무시로 `git push` 뒤 줄 끝까지 -f를 찾아 뒤 명령의
// -F(git commit -F, grep -F, ls -F)를 강제 푸시로 읽었고, -uf·+참조·따옴표로 감싼 플래그·줄 잇기는 놓쳤다.
// 이제 `git push`(git은 대소문자 무시: Windows) 뒤를 셸처럼 한 글자씩 읽어 그 명령의 단어만 모은다.
// - 따옴표·백슬래시는 풀어서 단어에 붙인다('-f', --for''ce, \+x → -f, --force, +x). 줄 잇기(\ + 줄바꿈)는 건너뛴다.
// - 따옴표 밖의 ; | 줄바꿈, 그리고 리다이렉션이 아닌 &(&&, 백그라운드)에서 멈춘다. >&·<&·&>는 리다이렉션이라 계속 읽는다.
// - 단어가 --force(값 없음), 소문자 f가 든 짧은 옵션 묶음(-f, -uf), +로 시작하는 참조, 또는 $·백틱(값이 안 보임)이면 차단.
//   --force-with-lease·--force-if-includes는 통과(-f는 소문자만: git push에 -F는 없다).
const GIT_PUSH_START = /\bgit(?:\.exe)?["']?(?:\s+(?:-[Cc]\s+\S+|--(?:git-dir|work-tree|namespace|exec-path|super-prefix|config-env)\s+\S+|-\S*))*\s+["']?push\b["']?/gi;
function pushWords(cmd, from) {
  const words = [];
  let w = "", has = false, q = null;
  const end = () => { if (has) words.push(w); w = ""; has = false; };
  for (let i = from; i < cmd.length; i++) {
    const c = cmd[i], n = cmd[i + 1];
    // 따옴표 안이어도 줄바꿈에서 멈춘다(예전 규칙처럼 줄 단위. 열린 따옴표가 다음 줄로 번지는 오탐을 막는다).
    if (q && (c === "\n" || c === "\r")) break;
    if (q === "'") { if (c === "'") q = null; else w += c; continue; }
    if (q === '"') {
      if (c === '"') q = null;
      else if (c === "\\" && n !== undefined) { w += n; i++; }
      else w += c;
      continue;
    }
    if (c === "'" || c === '"') { q = c; has = true; continue; }
    if (c === "\\") {
      if (n === "\n") { i++; continue; }
      if (n === "\r" && cmd[i + 2] === "\n") { i += 2; continue; }
      if (n !== undefined) { w += n; has = true; i++; }
      continue;
    }
    if (c === "|" && cmd[i - 1] === ">") { w += c; has = true; continue; } // >| 리다이렉션
    if (c === "\n" || c === "\r" || c === ";" || c === "|") break;
    if (c === "&") {
      if (/[<>]/.test(cmd[i - 1] || "") || n === ">") { w += c; has = true; continue; }
      break;
    }
    if (/\s/.test(c)) { end(); continue; }
    w += c; has = true;
  }
  end();
  return words;
}
// 값이 안 보이는 단어: $·백틱(치환), {(중괄호 확장), ((프로세스 치환). 푸시 인자에 쓸 일이 없으므로 막는다(fail-closed).
const OPAQUE_WORD = /[$`{(]/;
const FORCE_WORD = /^(?:--force|-[a-zA-Z0-9]*f[a-zA-Z0-9]*|\+.*)$/;
// 풀어낸 단어로 본 판정. main 규칙(원문 줄 정규식)이 놓치는 따옴표·백슬래시로 쪼갠 main(ma''in, ma\in)도 여기서 잡는다.
// --all·--mirror는 git이 받는 유일 약어(--al, --mi, --mir…)도 같은 뜻이다.
const PUSH_ALL_WORD = /^--(?:all?|mi(?:r(?:r(?:or?)?)?)?)(?:=|$)/;
// idx 위치가 따옴표 안인지(셸 규칙으로 앞에서부터 읽는다).
function quoteAt(cmd, idx) {
  let q = null;
  for (let i = 0; i < idx; i++) {
    const c = cmd[i];
    if (q === "'") { if (c === "'") q = null; continue; }
    if (c === "\\") { i++; continue; }
    if (q === '"') { if (c === '"') q = null; continue; }
    if (c === "'" || c === '"') q = c;
  }
  return q;
}
// 줄 나머지를 따옴표·백슬래시를 지우고 공백으로만 자른 단어(예전 규칙처럼 줄 끝까지, 구분자 무시).
function rawLineWords(cmd, from) {
  return cmd.slice(from).split(/\r?\n|\r/)[0].replace(/['"\\]/g, "").split(/\s+/).filter(Boolean);
}
function pushVerdict(cmd) {
  for (const m of cmd.matchAll(GIT_PUSH_START)) {
    const from = m.index + m[0].length;
    // git push가 따옴표 안에서 시작했으면(커밋 메시지·PR 본문의 글자, ssh host "git push …") 값이 안 보이는 글자
    // 검사만 건너뛴다. quoteAt는 주석·heredoc·$'…'을 몰라 틀릴 수 있으므로, 강제·main 판정은 따옴표 안이어도
    // 같은 스캐너(pushWords)에 줄 나머지 전체 단어(rawLineWords)까지 더해 본다. 오판해도 빠지는 것은 새로 더한 opaque뿐이다.
    const q = quoteAt(cmd, from);
    const scanned = pushWords(cmd, from);
    const words = q ? scanned.concat(rawLineWords(cmd, from)) : scanned;
    for (const x of words) {
      if (!q && OPAQUE_WORD.test(x)) return "opaque";
      if (PUSH_MAIN_AFTER.test(x) || PUSH_HEADS_AFTER.test(x) || PUSH_ALL.test(x) || PUSH_ALL_WORD.test(x)) return "main";
      if (FORCE_WORD.test(x)) return "force";
    }
  }
  return null;
}

// PR 병합은 대상 커밋을 고정해야 한다 (#394, D-60): 검수한 커밋과 병합되는 커밋이 다르면 안 된다.
// `gh api` 호출 하나(따옴표 안 구분자·; | & 줄바꿈 전까지, 줄 잇기는 이어 붙임)의 단어만 본다. 다른 명령이 sha를 대신 채워 주지 못한다.
// - 병합 경로 pulls/<n>/merge 에 PUT, 또는 pulls/<n>/auto_merge(ccr/ 포함)에 PUT 이면 `-f|-F|--field|--raw-field sha=<40자 16진>`이 있어야 한다.
//   메서드가 PUT인지 안 보이면($ 등) PUT으로 본다. 경로가 변수·$(…)·백틱이면 병합 경로일 수 있다고 보고, 40자 sha 글자가 같이 없으면 막는다(fail-closed). `gh api graphql`의 mergePullRequest·enablePullRequestAutoMerge도 막는다. 메서드 없음·GET·DELETE(자동 병합 해제)는 통과한다. --input 본문은 안 보이므로 PUT이면 막는다.
// - `gh pr merge`는 `--match-head-commit <40자>`가 있어야 한다.
const MERGE_PATH = /(?:^|\/)pulls\/[^\/\s]+\/(?:ccr\/)?(?:merge|auto_merge)(?:[?#]|$)/;
const SHA40 = /^[0-9a-f]{40}$/i;
const GH_API = /\bgh(?:\.exe)?\s+api\b/gi;
const GH_PR_MERGE = /\bgh(?:\.exe)?\s+pr\s+merge\b/gi;
function mergeWithoutSha(cmd) {
  for (const m of cmd.matchAll(GH_API)) {
    const words = pushWords(cmd, m.index + m[0].length);
    // GraphQL 병합 변이는 sha 고정이 없으므로 막는다.
    if (words.some((w) => /^graphql$/.test(w)) && words.some((w) => /mergePullRequest|enablePullRequestAutoMerge/.test(w))) return "gh api graphql";
    // 질의를 파일·표준입력에서 읽으면 글자를 볼 수 없으므로 graphql은 막는다.
    if (words.includes("graphql") && words.some((w) => w === "--input" || w.startsWith("--input=") || /^(?:query=)?@/.test(w))) return "gh api graphql";
    // 경로가 변수·$(…)·백틱이면 병합 경로일 수 있다고 본다(fail-closed). 값을 받는 옵션(-f -F -H -q 등)의 값은 경로가 아니다.
    const VALUE_OPT = /^(?:-[fFHq]|--(?:field|raw-field|header|jq|input|template|hostname|cache|preview))$/;
    const dynPath = words.some((w, i) => !w.startsWith("-") && /[$`]/.test(w) && !VALUE_OPT.test(words[i - 1] ?? ""));
    if (!words.some((w) => MERGE_PATH.test(w)) && !dynPath) continue;
    const methods = [];
    words.forEach((w, i) => {
      let v = null;
      if (w === "-X" || w === "--method") v = words[i + 1] ?? "$";
      else if (/^-X./.test(w)) v = w.slice(2).replace(/^=/, "");
      else if (w.startsWith("--method=")) v = w.slice(9);
      if (v !== null) methods.push(v);
    });
    const isPut = methods.some((v) => /^put$/i.test(v) || /[$`{(]/.test(v));
    if (!isPut) continue;
    // --input 이 있으면 gh 는 -f 값을 쿼리 문자열로 보내고 본문은 보이지 않으므로 sha 고정이 성립하지 않는다.
    if (words.some((w) => w === "--input" || w.startsWith("--input="))) return "gh api --input";
    const pinned = words.some((w, i) =>
      (/^(?:-[fF]|--(?:raw-)?field)$/.test(w) && /^sha=/.test(words[i + 1] ?? "") && SHA40.test(words[i + 1].slice(4))) ||
      (/^(?:-[fF]|--(?:raw-)?field=)sha=/.test(w) && SHA40.test(w.slice(w.indexOf("sha=") + 4))));
    if (!pinned) return "gh api";
  }
  for (const m of cmd.matchAll(GH_PR_MERGE)) {
    const words = pushWords(cmd, m.index + m[0].length);
    const pinned = words.some((w, i) => (w === "--match-head-commit" && SHA40.test(words[i + 1] ?? "")) || (w.startsWith("--match-head-commit=") && SHA40.test(w.slice(20))));
    if (!pinned) return "gh pr merge";
  }
  return null;
}

function block(msg) {
  process.stderr.write(`[guard] 차단: ${msg}\n`);
  process.exit(2);
}

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (raw += c));
process.stdin.on("end", () => {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    block("가드가 입력을 해석하지 못했습니다(안전을 위해 차단).");
  }
  if (!data || typeof data !== "object") block("가드 입력이 객체가 아닙니다(안전을 위해 차단).");
  const tool = data.tool_name || "";
  const input = data.tool_input || {};

  if (tool === "Bash" || tool === "PowerShell") {
    const cmd = String(input.command || "");
    const rules = [
      [/git\s+(reset\s+--hard|clean\s+-[a-z]*f)/i, "작업 내용을 지우는 git 명령 금지."],
      [/\brm\s+-[a-z]*r[a-z]*\s+(\/|~|\$HOME|[a-z]:[\\\/]?)(\s|$)/i, "루트·홈·드라이브 삭제 금지."],
      [/Remove-Item[^\n]*-Recurse[^\n]*(\s[a-z]:\\?(\s|$)|\$HOME|~)/i, "드라이브·홈 재귀 삭제 금지."],
      [new RegExp(`(--profile[\\s=]+\\S*${PROD.source}|AWS_PROFILE=\\S*${PROD.source})`, "i"), "운영 AWS 프로필 사용 금지. 개발 계정만 사용하세요."],
      [new RegExp(`(--profile[\\s=]+\\S*${CUSTOMER.source}|AWS_PROFILE=\\S*${CUSTOMER.source})`, "i"), "실고객 프로필은 에이전트가 쓰지 않습니다. 사람이 별도 터미널에서 작업하세요."],
      [/\b(sam|cdk|terraform)\s+(deploy|apply|destroy)\b/i, "에이전트는 배포하지 않습니다. GitHub Actions로 배포하세요."],
      [/prisma\s+db\s+push\b/i, "db push 금지. prisma migrate dev / migrate deploy를 쓰세요."],
      [/(^|[\s"'\/\\=<>|;])\.env(?!\.example)(\.[\w-]+)?(?=$|[\s"'<>|;])/i, "환경변수 파일 접근 금지(.env.example만 허용)."],
      [/\.aws[\\\/](credentials|sso[\\\/]cache)/i, "AWS 자격증명·SSO 캐시 접근 금지."],
      [/\b(aws\s+sso\s+login|aws\s+configure\s+export-credentials)\b/i, "SSO 로그인과 자격증명 내보내기는 사람이 직접 합니다."],
    ];
    // 진단: hook 입력에 agent_type이 실제로 오는지 확인할 때 쓴다(적용 직후 확인). 항상 차단하고 이름만 보여 준다.
    if (cmd.trim() === ": guard-whoami") block(`whoami agent_type=${typeof data.agent_type === "string" && data.agent_type ? data.agent_type : "(none)"}`);
    if (pushesToMain(cmd)) block("main/master 직접 푸시 금지. agent/ 브랜치에 푸시하고 PR을 만드세요.");
    const verdict = pushVerdict(cmd);
    if (verdict === "main") block("main/master 직접 푸시 금지. agent/ 브랜치에 푸시하고 PR을 만드세요.");
    if (verdict === "force") block("강제 푸시 금지.");
    if (verdict === "opaque") block("푸시 인자에 $·백틱·{·( 가 있어 대상이 안 보입니다. 브랜치 이름을 글자로 쓰세요.");
    const unpinned = mergeWithoutSha(cmd);
    if (unpinned) block(`PR 병합은 대상 커밋을 고정해야 합니다(${unpinned}). 검수한 head 커밋을 \`-f sha=<40자>\`(gh pr merge는 \`--match-head-commit <40자>\`)로 주세요. 변수·$(…)는 안 됩니다. 40자 값을 글자로 쓰세요.`);
    for (const [re, msg] of rules) if (re.test(cmd)) block(msg);
    // 접두어가 붙은 이름(project:security 등)도 마지막 조각으로 맞춘다(#301 security 권고).
    const agentName = typeof data.agent_type === "string" ? data.agent_type.split(":").pop() : "";
    const profile = Object.hasOwn(READONLY_AGENTS, agentName) ? READONLY_AGENTS[agentName] : null;
    if (profile) {
      const r = spawnSync(process.execPath, [READONLY_HOOK, profile], { input: JSON.stringify({ tool_input: { command: cmd } }), encoding: "utf8", timeout: 5000, maxBuffer: 1 << 20 });
      if (r.status !== 0) {
        process.stderr.write(r.status === 2 && r.stderr ? r.stderr : `[guard] 차단: 읽기 전용 검사(${profile})를 실행하지 못했습니다(안전을 위해 차단).\n`);
        process.exit(2);
      }
    }
  }

  if (["Read", "Edit", "Write", "MultiEdit", "NotebookEdit", "Grep", "Glob"].includes(tool)) {
    const p = String(input.file_path || input.notebook_path || input.path || input.pattern || input.glob || "").replace(/\\/g, "/");
    if (/(^|\/)\.env(\.[^/]*)?$/.test(p) && !p.endsWith(".env.example")) block("환경변수 파일 접근 금지(.env.example만 허용).");
    if (/\.aws\/(credentials|sso\/cache)|id_rsa|\.pem$|\.pfx$/.test(p)) block("자격증명·키 파일 접근 금지.");
    const protectedPath = /(^|\/)(\.claude\/(settings[^/]*\.json|hooks|tools|agents|skills|workflows)|harness\/(hooks|tools))(\/|$)/i;
    if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(tool) &&
        (protectedPath.test(p) || protectedPath.test(posix.normalize(p)))) block("가드 설정은 사람이 직접 고칩니다.");
  }

  process.exit(0);
});
