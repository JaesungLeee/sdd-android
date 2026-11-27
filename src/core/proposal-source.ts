import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isMap, parse, parseDocument } from "yaml";
import type { Fetch } from "../openapi/spec.js";
import { Refusal, type Repo } from "./repo.js";

/**
 * 밖에서 만든 기획서의 출처. 팀은 공용 기획서를 위키에서 만들고 Android는 그것을 받아 체인을 잇는다.
 * 출처가 URL이면 `.sdd-android/config.yaml`의 `proposal.source`에 적어 다음 가져오기의 기본값으로 쓴다.
 */

export interface ProposalSource {
  kind: "url" | "file";
  /** 받은 그대로의 인자나 설정 값. */
  given: string;
  /** 실제로 읽는 곳. URL이거나 절대 경로다. */
  location: string;
  /** GitHub 화면 주소를 raw 주소로 바꿨으면 원래 주소. */
  convertedFrom?: string;
}

const GITHUB_PAGE = /^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/i;

/** http(s)면 URL, 아니면 로컬 파일이다. GitHub의 blob·raw 화면 주소는 내용을 그대로 주는 raw 주소로 바꾼다. */
export function resolveSource(raw: string, cwd: string = process.cwd()): ProposalSource {
  const given = raw.trim();
  if (given === "") throw new Refusal("기획서의 출처가 비어 있다");
  if (/^https?:\/\//i.test(given)) {
    // 화면 주소의 쿼리와 해시(?plain=1, #L10)는 raw 주소에서 뜻이 없다.
    const bare = given.replace(/[?#].*$/, "");
    const page = GITHUB_PAGE.exec(bare);
    if (page) {
      const location = `https://raw.githubusercontent.com/${page[1]}/${page[2]}/${page[3]}`;
      return { kind: "url", given, location, convertedFrom: given };
    }
    return { kind: "url", given, location: given };
  }
  const expanded = given === "~" ? os.homedir() : given.startsWith("~/") ? path.join(os.homedir(), given.slice(2)) : given;
  return { kind: "file", given, location: path.resolve(cwd, expanded) };
}

/** 출처의 텍스트를 읽는다. 받지 못하면 거부한다. */
export async function readSource(source: ProposalSource, fetchImpl: Fetch = fetch): Promise<string> {
  if (source.kind === "file") {
    if (!fs.existsSync(source.location) || !fs.statSync(source.location).isFile()) {
      throw new Refusal(`기획서 파일이 없다: ${source.location}`);
    }
    return fs.readFileSync(source.location, "utf8");
  }
  let response: Awaited<ReturnType<Fetch>>;
  try {
    response = await fetchImpl(source.location, { signal: AbortSignal.timeout(30_000), headers: { accept: "text/markdown, text/plain, */*" } });
  } catch (error) {
    throw new Refusal(`기획서를 받지 못했다(${error instanceof Error ? error.message : String(error)}): ${source.location}`);
  }
  if (!response.ok) {
    const hint = response.status === 404 ? ". 주소와 브랜치를 확인한다. 비공개 저장소의 raw 주소는 인증 없이 받을 수 없다" : "";
    throw new Refusal(`기획서를 받지 못했다(HTTP ${response.status}): ${source.location}${hint}`);
  }
  return response.text();
}

function configFile(repo: Repo): string {
  return path.join(repo.root, ".sdd-android", "config.yaml");
}

/** 설정의 `proposal.source` 값. 형식은 보지 않는다. `check`가 본다. */
export function readProposalSourceRaw(repo: Repo): unknown {
  const proposal = readProposalConfig(repo);
  return proposal && typeof proposal === "object" ? (proposal as { source?: unknown }).source : undefined;
}

/** 기록된 출처. 없으면 이 레포 안에서 기획서를 쓴다. */
export function proposalSource(repo: Repo): string | undefined {
  const raw = readProposalSourceRaw(repo);
  return typeof raw === "string" && raw.trim() !== "" ? raw.trim() : undefined;
}

/** `proposal`이 비어 있는지(`proposal:`만 남은 줄). 출처가 없는 것으로 본다. */
function isEmptyValue(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === "string" && value.trim() === "");
}

/** 설정의 `proposal` 값이 출처를 담을 수 없는 모양이면 그 까닭. 없거나 비어 있거나 묶음이면 된다. */
export function proposalShapeProblem(value: unknown): string | undefined {
  if (isEmptyValue(value) || (value !== null && typeof value === "object" && !Array.isArray(value))) return undefined;
  return `proposal이 키와 값의 묶음이 아니다: ${JSON.stringify(value)}. proposal: 아래에 source: <URL>을 두는 모양이다. 고치거나 지운다`;
}

/** 설정의 `proposal` 값. 설정이 없거나 읽지 못하면 undefined다. */
export function readProposalConfig(repo: Repo): unknown {
  try {
    return (parse(fs.readFileSync(configFile(repo), "utf8")) as { proposal?: unknown } | null)?.proposal;
  } catch {
    return undefined;
  }
}

/** 출처를 적을 수 없는 설정이면 그 까닭. 아무것도 쓰기 전에 본다. */
export function proposalConfigProblem(repo: Repo): string | undefined {
  const file = configFile(repo);
  if (!fs.existsSync(file)) return ".sdd-android/config.yaml이 없다";
  const doc = parseDocument(fs.readFileSync(file, "utf8"));
  if (doc.errors.length > 0) return `.sdd-android/config.yaml을 읽을 수 없다: ${doc.errors[0]!.message}`;
  const problem = proposalShapeProblem((doc.toJS() as { proposal?: unknown } | null)?.proposal);
  return problem && `.sdd-android/config.yaml의 ${problem}`;
}

/** 출처를 적는다. 설정 파일의 다른 내용과 주석은 그대로 둔다. 비어 있는 `proposal:`은 묶음으로 바꾼다. */
export function writeProposalSource(repo: Repo, url: string): void {
  const problem = proposalConfigProblem(repo);
  if (problem) throw new Refusal(problem);
  const file = configFile(repo);
  const doc = parseDocument(fs.readFileSync(file, "utf8"));
  if (doc.has("proposal") && !isMap(doc.get("proposal"))) doc.set("proposal", doc.createNode({ source: url }));
  else doc.setIn(["proposal", "source"], url);
  fs.writeFileSync(file, doc.toString());
}

/** 출처가 기록된 레포에서 기획서를 직접 쓰려 할 때의 안내. */
export function importedMessage(source: string): string {
  return `출처가 기록된 기획서다(${source}). doc import proposal로 받는다. 레포 안에서 쓰려면 .sdd-android/config.yaml의 proposal.source를 지운다.`;
}

/** 출처가 기록된 레포의 기획서는 가져오기로만 바꾼다. */
export function assertNotImported(repo: Repo): void {
  const source = proposalSource(repo);
  if (source) throw new Refusal(importedMessage(source));
}
