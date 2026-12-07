#!/usr/bin/env node
// PreToolUse 가드. Windows(Git Bash)와 macOS/Linux 모두에서 동작하도록 Node로 작성.
// 종료 코드 2 = 차단(stderr가 Claude에게 전달됨), 0 = 허용.
// 입력을 해석하지 못하면 통과시키지 않고 차단한다(fail-closed).

const PROD = /(prod|production|운영)/i; // 운영 AWS 프로필·계정 별칭에 맞게 수정
const CUSTOMER = /(cust-|customer-)/i;  // 실고객 SSO 프로필 접두어에 맞게 수정

// main/master 푸시 (#289, #293): `git push`가 있는 위치는 원본처럼 넓게 잡고(앞의 env·time·sudo·경로·괄호·따옴표,
// 사이의 전역 옵션 -C x / -c k=v / --git-dir= 허용), 대상 판정만 좁힌다. 명령을 ; && || | 줄바꿈으로 나눈 조각마다
// push 뒤의 토큰(# 토큰에서 멈추고, 리다이렉션 토큰과 그 대상 파일만 건너뛰고, 따옴표·괄호는 벗김) 중 하나라도 main·master·+main·:main·HEAD:main·*:main·
// refs/heads/main 이거나 --all·--mirror 이면 차단한다. `origin/main`, `fix/remove-main-link`, 커밋 메시지는 대상이 아니다.
// 대상이 보이지 않는 형태(bash -c, sh -c, eval, $(, 백틱, xargs)는 git push와 같이 있으면 차단(fail-closed).
const PUSH_MAIN_REFSPEC = /^\+?(?:[^:]*:)?(?:refs\/heads\/)?(?:main|master)$/i;
const GIT_PUSH = /\bgit(?:\.exe)?["']?((?:\s+(?:-[Cc]\s+\S+|--(?:git-dir|work-tree|namespace|exec-path|super-prefix|config-env)\s+\S+|-\S*))*)\s+["']?push\b([\s\S]*)$/;
const OPAQUE = /\b(?:bash|sh|zsh|dash)\s+-\w*c\b|\beval\b|\$\(|`|\bxargs\b/;
function pushesToMain(cmd) {
  if (OPAQUE.test(cmd) && /\bgit(?:\.exe)?["']?[\s\S]*\bpush\b/.test(cmd)) return true;
  for (const seg of cmd.split(/&&|\|\||;|\||\r?\n|\r/)) {
    const m = GIT_PUSH.exec(seg);
    if (!m) continue;
    // 토큰 단위로 본다: `#` 토큰에서 멈추고, 리다이렉션 토큰(과 `> file` 형태의 대상 파일)만 건너뛴다.
    const toks = m[2].trim().split(/\s+/);
    for (let i = 0; i < toks.length; i++) {
      if (toks[i].startsWith("#")) break;
      const rd = /^(?:\d*|&)(?:>>?|<)(.*)$/.exec(toks[i]);
      if (rd) { if (rd[1] === "") i++; continue; }
      if (toks[i] === "&") continue;
      const a = toks[i].replace(/^["'(`{$]+|["')`};&]+$/g, "");
      if (!a) continue;
      if (a === "--all" || a === "--mirror") return true;
      if (a.startsWith("-")) continue;
      if (PUSH_MAIN_REFSPEC.test(a)) return true;
    }
  }
  return false;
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
  const tool = data.tool_name || "";
  const input = data.tool_input || {};

  if (tool === "Bash" || tool === "PowerShell") {
    const cmd = String(input.command || "");
    const rules = [
      [/git\s+push\b[^\n]*(\s--force\b|\s-f\b)(?!-with-lease)/i, "강제 푸시 금지."],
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
    if (pushesToMain(cmd)) block("main/master 직접 푸시 금지. agent/ 브랜치에 푸시하고 PR을 만드세요.");
    for (const [re, msg] of rules) if (re.test(cmd)) block(msg);
  }

  if (["Read", "Edit", "Write", "MultiEdit", "NotebookEdit", "Grep", "Glob"].includes(tool)) {
    const p = String(input.file_path || input.path || input.pattern || input.glob || "").replace(/\\/g, "/");
    if (/(^|\/)\.env(\.[^/]*)?$/.test(p) && !p.endsWith(".env.example")) block("환경변수 파일 접근 금지(.env.example만 허용).");
    if (/\.aws\/(credentials|sso\/cache)|id_rsa|\.pem$|\.pfx$/.test(p)) block("자격증명·키 파일 접근 금지.");
    if (/(^|\/)\.claude\/(settings[^/]*\.json|hooks\/)/.test(p) && ["Edit", "Write", "MultiEdit"].includes(tool)) block("가드 설정은 사람이 직접 고칩니다.");
  }

  process.exit(0);
});
