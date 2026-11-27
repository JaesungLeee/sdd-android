import { init, type InitOptions, type InitResult } from "./init.js";
import { formatInitImport, importAfterInit, type InitImport } from "./proposal-import.js";
import type { Fetch } from "../openapi/spec.js";

/** 설치 뒤에 보이는 안내. */
export const SETUP_HINT = "구현 단계를 쓰기 전에 터미널에서 sdd-android impl setup을 실행해 검사 명령을 정한다. 프로젝트에서 찾은 도구를 보여 주고 묻는다.";
export const FIGMA_HINT = "Figma를 쓰면 sdd-android figma setup --server desktop|remote --name <등록 이름>으로 서버와 권한을 정한다.";

export interface InstallImportOptions {
  /** 시험용. 없으면 전역 fetch다. */
  fetch?: Fetch;
  /** 로컬 파일 출처의 기준 디렉터리. 없으면 작업 디렉터리다. */
  cwd?: string;
}

export interface Installed {
  installed: InitResult;
  /** 출처가 있을 때만 있다. */
  imported?: InitImport;
}

/** 설치하고, 기획서 출처가 있으면 이어서 가져온다. 가져오기가 실패해도 설치는 그대로다. */
export async function installAndImport(options: InitOptions, extra: InstallImportOptions = {}): Promise<Installed> {
  const installed = init(options);
  if (!options.proposal) return { installed };
  return { installed, imported: await importAfterInit(options.target, options.proposal, extra) };
}

/** `--json` 데이터. 가져오기 결과나 오류는 `import`에 든다. */
export function initData({ installed, imported }: Installed): InitResult & { import?: InitImport } {
  return { ...installed, ...(imported ? { import: imported } : {}) };
}

export function formatInit(result: InitResult, version: string): string {
  const lines = [
    `sdd-android ${version}을 설치했다.`,
    ...result.files.map((file) => `- ${file}`),
    ...result.backedUp.map((moved) => `옮겼다: ${moved.from} → ${moved.to}`),
    "",
    result.skills.length > 0
      ? `첫 단계: /${result.skills.find((name) => name.endsWith("constitution")) ?? result.skills[0]}`
      : "",
  ];
  return lines.join("\n").trimEnd();
}

/** 묻지 않는 설치. 설치, 가져오기, 안내 순으로 보인다. */
export async function initQuietly(options: InitOptions, extra: InstallImportOptions = {}): Promise<{ text: string; data: unknown }> {
  const done = await installAndImport(options, extra);
  const text = [
    formatInit(done.installed, options.version),
    ...(done.imported ? ["", formatInitImport(done.imported), ""] : []),
    SETUP_HINT,
    FIGMA_HINT,
  ];
  return { text: text.join("\n"), data: initData(done) };
}
