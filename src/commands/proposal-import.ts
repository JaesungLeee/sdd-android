import path from "node:path";
import type { BasedOn, Meta, Revision } from "../core/frontmatter.js";
import { parseDoc } from "../core/frontmatter.js";
import { diffHashes, hashBody, isUnchanged, OUTSIDE, type Hashes } from "../core/hash.js";
import { findStrikethrough, ITEM_ID_PATTERN, splitItems, strikethroughProblem } from "../core/items.js";
import {
  proposalConfigProblem,
  proposalSource,
  readSource,
  resolveSource,
  writeProposalSource,
  type ProposalSource,
} from "../core/proposal-source.js";
import { refuseLegacyProposal } from "../core/legacy.js";
import { docPath, listFeatures, loadDoc, openRepo, Refusal, writeDoc, writeFile, writeHashes, type Repo } from "../core/repo.js";
import type { Fetch } from "../openapi/spec.js";
import { bumpVersion, compareVersions, isGrade, isVersion, maxGrade, type Grade } from "../core/version.js";
import { staleDocs, type StaleDoc } from "./doc.js";
import { verdictText } from "./gate.js";

/**
 * 밖에서 만든 기획서를 가져온다. 받은 텍스트를 그대로 저장하고 해시만 기록한다.
 * 버전과 등급은 상위(위키)의 규칙으로 이미 정해진 것이라 다시 계산하지 않고, 형식과 이어짐만 본다.
 */

export interface ImportOptions {
  /** 체인을 새로 시작한다. 모든 spec의 `based_on.proposal`을 비운다. */
  restart?: boolean;
  /** 시험용. 없으면 전역 fetch다. */
  fetch?: Fetch;
  /** 로컬 파일 출처의 기준 디렉터리. 없으면 작업 디렉터리다. */
  cwd?: string;
}

export interface ClearedBase {
  /** 저장소 루트에서 본 spec의 경로. */
  spec: string;
  /** 지운 옛 기준. */
  base: BasedOn;
}

export interface ImportResult {
  /** `new`는 처음, `update`는 같은 체인의 다음 버전, `restart`는 체인을 새로 시작, `unchanged`는 같은 것이다. */
  mode: "new" | "update" | "restart" | "unchanged";
  path: string;
  version: string;
  /** 가져오기 전의 버전. */
  previous?: string;
  source: ProposalSource;
  /** 출처 기록. 로컬 파일은 기록하지 않는다. */
  recorded: "added" | "changed" | "same" | "not-recorded";
  /** 바꾸기 전에 기록돼 있던 출처. */
  previousSource?: string;
  stale: StaleDoc[];
  cleared: ClearedBase[];
  warnings: string[];
}

const META_KEYS = ["version", "status", "created", "updated", "revisions"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function atLeastOne(version: string): boolean {
  return compareVersions(version, "1.0.0") >= 0;
}

interface Checked {
  meta: Meta;
  body: string;
  version: string;
  revisions: Revision[];
}

/** 받은 내용 때문에 거부한다. 레포 쪽 사정(작성 중, 로컬 수정)으로 거부하는 것과 나눠, 받은 곳을 덧붙인다. */
class ReceivedRefusal extends Refusal {}

/** 받은 기획서의 형식을 본다. 문제를 모두 모아 한 번에 거부한다. */
export function validateProposal(text: string): Checked {
  const problems: string[] = [];
  const parsed = parseDoc(text);
  const meta = parsed.meta as Record<string, unknown>;

  if (!parsed.hasFrontmatter) problems.push("frontmatter가 없다");
  else if (parsed.error) problems.push(parsed.error);
  else {
    const missing = META_KEYS.filter((key) => !Object.hasOwn(meta, key));
    const extra = Object.keys(meta).filter((key) => !META_KEYS.includes(key));
    if (missing.length > 0) problems.push(`frontmatter에 없는 키가 있다: ${missing.join(", ")}`);
    if (extra.length > 0) problems.push(`frontmatter에 받지 않는 키가 있다: ${extra.join(", ")}. 키는 ${META_KEYS.join(", ")}뿐이다`);

    if (Object.hasOwn(meta, "status") && meta.status !== "created") problems.push(`status가 created가 아니다: ${String(meta.status)}`);
    if (Object.hasOwn(meta, "version")) {
      if (!isVersion(meta.version)) problems.push(`version이 버전 형식이 아니다: ${String(meta.version)}`);
      else if (!atLeastOne(meta.version)) problems.push(`version이 1.0.0보다 낮다: ${meta.version}. 0.x는 아직 확정되지 않은 기획서다`);
    }
    for (const key of ["created", "updated"]) {
      if (Object.hasOwn(meta, key) && !(typeof meta[key] === "string" && DATE.test(meta[key]))) {
        problems.push(`${key}가 YYYY-MM-DD 형식이 아니다: ${String(meta[key])}`);
      }
    }
    if (Object.hasOwn(meta, "revisions")) checkRevisions(meta.revisions, meta.version, problems);
  }

  const split = splitItems(parsed.body);
  if (split.duplicates.length > 0) problems.push(`항목 ID가 중복됐다: ${split.duplicates.join(", ")}`);
  // 상위가 중첩된 항목에만 등급을 매기면, 바깥 항목에 의존하는 spec이 뒤처진 것으로 나오지 않는다.
  if (split.nested.length > 0) {
    problems.push(`항목 안에 다른 항목의 제목이 있다: ${split.nested.join(", ")}. 항목은 같은 수준의 제목으로 나란히 둔다`);
  }

  if (problems.length > 0) {
    throw new ReceivedRefusal(["받은 기획서가 형식에 맞지 않아 가져오지 않았다. 아무것도 쓰지 않았다.", ...problems.map((problem) => `- ${problem}`)].join("\n"));
  }
  return { meta: parsed.meta, body: parsed.body, version: meta.version as string, revisions: meta.revisions as Revision[] };
}

function checkRevisions(raw: unknown, version: unknown, problems: string[]): void {
  if (!Array.isArray(raw) || raw.length === 0) {
    problems.push("revisions가 하나 이상의 개정 기록 목록이 아니다");
    return;
  }
  raw.forEach((entry: unknown, index) => {
    const label = `revisions[${index}]`;
    if (!isRecord(entry)) {
      problems.push(`${label}가 개정 기록이 아니다`);
      return;
    }
    const current = entry.version;
    if (!isVersion(current)) problems.push(`${label}의 version이 버전 형식이 아니다: ${String(current)}`);
    if (!(typeof entry.date === "string" && DATE.test(entry.date))) problems.push(`${label}의 date가 YYYY-MM-DD 형식이 아니다: ${String(entry.date)}`);

    let grades: Grade[] | undefined;
    if (entry.items !== undefined || index > 0) grades = checkItems(entry.items, label, index > 0, problems);

    const previous = index > 0 && isRecord(raw[index - 1]) ? (raw[index - 1] as Record<string, unknown>).version : undefined;
    if (index === 0 || !isVersion(previous) || !isVersion(current)) return;
    if (compareVersions(previous, current) >= 0) {
      problems.push(`개정 기록의 버전이 순서대로가 아니다: ${previous} 다음에 ${current}`);
      return;
    }
    // 확정된 뒤의 개정은 등급대로 오른다. 0.x 구간은 작성 중의 기록이라 보지 않는다.
    const grade = grades && grades.length > 0 ? maxGrade(grades) : null;
    if (atLeastOne(previous) && grade) {
      const expected = bumpVersion(previous, grade);
      if (expected !== current) problems.push(`${label}의 버전이 등급대로 오르지 않았다: ${previous}에서 ${grade}면 ${expected}인데 ${current}다`);
    }
  });
  const last = raw[raw.length - 1];
  if (isVersion(version) && isRecord(last) && last.version !== version) {
    problems.push(`version(${version})이 개정 기록의 마지막 항목(${String(last.version)})과 다르다`);
  }
}

/** 개정 기록의 items. 맞는 등급만 돌려준다. */
function checkItems(raw: unknown, label: string, required: boolean, problems: string[]): Grade[] {
  // 첫 기록은 바뀐 항목이 없으니 items가 없거나 비어 있어도 된다.
  if (raw !== undefined && !isRecord(raw)) {
    problems.push(`${label}의 items가 항목과 등급의 묶음이 아니다`);
    return [];
  }
  if (!raw || Object.keys(raw).length === 0) {
    if (required) problems.push(`${label}에 바뀐 항목과 등급(items)이 없다`);
    return [];
  }
  const grades: Grade[] = [];
  for (const [id, grade] of Object.entries(raw)) {
    if (id !== OUTSIDE && !ITEM_ID_PATTERN.test(id)) problems.push(`${label}의 항목 ID가 형식에 맞지 않는다: ${id}`);
    if (!isGrade(grade)) problems.push(`${label}의 등급이 아니다: ${id}=${String(grade)}`);
    else grades.push(grade);
  }
  return grades;
}

/** 키 순서와 무관하게 값을 비교하려고 키를 정렬해 적는다. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** 받은 개정 기록이 지금의 기록을 그대로 잇는지. */
function continues(existing: Revision[], received: Revision[]): boolean {
  if (existing.length === 0 || existing.length >= received.length) return false;
  return existing.every((revision, index) => canonical(revision) === canonical(received[index]));
}

/** 바뀐 항목 가운데 새 개정 기록의 items에 없는 것. 그 항목에 의존하는 spec이 뒤처진 것으로 나오지 않는다. */
function uncovered(recorded: Hashes, incoming: Hashes, added: Revision[]): string[] {
  const covered = new Set<string>();
  for (const revision of added) for (const id of Object.keys(revision.items ?? {})) covered.add(id);
  const diff = diffHashes(recorded, incoming);
  return [...diff.changed, ...diff.added, ...diff.removed].filter((id) => !covered.has(id));
}

type Plan = { mode: ImportResult["mode"]; previous?: string; warnings: string[] };

/** 지금의 기획서와 받은 기획서의 관계를 가린다. 쓰지 않고 거부할 것은 여기서 거부한다. */
function plan(repo: Repo, checked: Checked, incoming: Hashes, restart: boolean): Plan {
  const existing = loadDoc(repo, "proposal");
  if (!existing) return { mode: "new", warnings: [] };
  if (existing.parsed.error || existing.conflict) {
    throw new Refusal(`지금의 기획서를 읽을 수 없다: ${existing.path}${existing.parsed.error ? ` (${existing.parsed.error})` : ""}. 병합 충돌이면 먼저 푼다.`);
  }
  if (existing.meta.status !== "created" || !existing.meta.version) {
    if (!restart) throw new Refusal("작성 중인 기획서(draft)가 있다. 가져오면 작성 중인 내용이 사라진다. 버리고 가져오려면 --restart를 붙인다.");
    return { mode: "restart", warnings: [] };
  }
  const previous = existing.meta.version;
  if (existing.unrecorded) {
    throw new Refusal(
      `기획서가 기록된 뒤 레포 안에서 고쳐졌다(${existing.path}). 가져온 기획서는 Android에서 고치지 않는다. 고친 것을 되돌리거나 버린 뒤 가져온다. 바꿀 내용은 상위(위키)의 기획서에 반영한다.`,
    );
  }
  if (previous === checked.version) {
    if (isUnchanged(diffHashes(existing.current, incoming))) {
      // 버전과 본문이 같아도 개정 기록이 다르면 다른 체인일 수 있다. 다음 갱신은 지금의 기록을 기준으로 잇는다.
      const same = canonical(existing.meta.revisions ?? []) === canonical(checked.revisions);
      const warnings = same
        ? []
        : [`버전과 본문은 같은데 개정 기록(revisions)이 지금의 기획서와 다르다. 쓰지 않았다. 다음 가져오기는 지금의 기록을 잇는지 본다. 상위의 개정 기록을 확인한다`];
      return { mode: "unchanged", previous, warnings };
    }
    throw new ReceivedRefusal(`같은 버전(${previous})인데 본문이 다르다. 상위에서 본문을 고쳤으면 개정을 기록해 버전을 올린 뒤 가져온다.`);
  }
  const before = existing.meta.revisions ?? [];
  if (compareVersions(checked.version, previous) > 0 && continues(before, checked.revisions)) {
    const added = checked.revisions.slice(before.length);
    const missed = uncovered(existing.recorded?.hashes ?? existing.current, incoming, added);
    const warnings = missed.map(
      (id) => `바뀐 곳(${id === OUTSIDE ? "항목 밖, *" : id})이 새 개정 기록의 items에 없다. 그것에 의존하는 spec이 뒤처진 것으로 나오지 않는다. 상위의 개정 기록을 확인한다`,
    );
    return { mode: "update", previous, warnings };
  }
  if (!restart) {
    const why =
      compareVersions(checked.version, previous) < 0
        ? `받은 버전(${checked.version})이 지금의 버전(${previous})보다 낮다`
        : `받은 기획서(${checked.version})의 개정 기록이 지금의 기획서(${previous})의 기록을 잇지 않는다`;
    throw new ReceivedRefusal(`${why}. 체인을 새로 시작하려면 --restart를 붙인다. 모든 spec의 기획서 기준(based_on.proposal)이 비워지고, feature마다 의존 항목을 다시 골라야 한다.`);
  }
  return { mode: "restart", previous, warnings: [] };
}

/** 체인을 새로 시작할 때 비울 spec. 읽지 못하는 spec이 있으면 아무것도 쓰기 전에 거부한다. */
function specsToClear(repo: Repo): { feature: string; meta: Meta; body: string; path: string; base: BasedOn }[] {
  const found: { feature: string; meta: Meta; body: string; path: string; base: BasedOn }[] = [];
  for (const feature of listFeatures(repo)) {
    const spec = loadDoc(repo, "spec", feature);
    if (!spec) continue;
    if (spec.parsed.error) throw new Refusal(`spec의 frontmatter를 읽을 수 없어 기준을 비우지 못한다: ${spec.path} (${spec.parsed.error}). 먼저 고친다.`);
    const base = spec.meta.based_on?.proposal;
    if (base) found.push({ feature, meta: spec.meta, body: spec.body, path: spec.path, base });
  }
  return found;
}

/** 받은 내용이 거부되면 어디서 받았는지 덧붙인다. 기록된 출처를 썼거나 화면 주소를 바꿨으면 받은 곳이 메시지에 없기 때문이다. */
function withSource<T>(source: ProposalSource, body: () => T): T {
  try {
    return body();
  } catch (error) {
    if (!(error instanceof ReceivedRefusal)) throw error;
    const converted = source.convertedFrom ? ` (${source.convertedFrom}에서 바꾼 주소)` : "";
    throw new Refusal(`${error.message}\n받은 곳: ${source.location}${converted}`);
  }
}

/** 기획서를 출처에서 받아 저장한다. 출처가 없으면 기록된 `proposal.source`를 쓴다. */
export async function docImport(repo: Repo, sourceArg: string | undefined, options: ImportOptions = {}): Promise<ImportResult> {
  const previousSource = proposalSource(repo);
  const raw = sourceArg ?? previousSource;
  if (!raw) throw new Refusal("기획서의 출처가 없다. doc import proposal <URL|파일>로 준다. URL이면 기록되어 다음부터 생략할 수 있다.");
  const source = resolveSource(raw, options.cwd);
  refuseLegacyProposal(repo);

  const text = (await readSource(source, options.fetch)).replace(/\r\n?/g, "\n");
  const checked = withSource(source, () => validateProposal(text));
  const incoming = hashBody("proposal", checked.body);
  const { mode, previous, warnings } = withSource(source, () => plan(repo, checked, incoming, options.restart === true));
  // 작성 규칙이라 거부하지 않고 알린다. 받은 기획서는 레포 안에서 고치지 않으므로 상위에서 고친다.
  const struck = findStrikethrough(checked.body);
  if (struck.length > 0) warnings.push(`${strikethroughProblem(struck)}. 상위의 기획서에서 고친다`);
  const clearing = mode === "restart" ? specsToClear(repo) : [];
  const record = source.kind === "url" && previousSource !== source.location;
  if (record) {
    const problem = proposalConfigProblem(repo);
    if (problem) throw new Refusal(`${problem}. 출처를 기록할 수 없어 아무것도 쓰지 않았다.`);
  }

  const file = docPath(repo, "proposal");
  if (mode !== "unchanged") {
    writeFile(file, text);
    writeHashes(repo, "proposal", undefined, { version: checked.version, hashes: incoming });
  }
  const cleared: ClearedBase[] = [];
  for (const spec of clearing) {
    const { proposal: _dropped, ...rest } = spec.meta.based_on ?? {};
    const meta: Meta = { ...spec.meta };
    if (Object.keys(rest).length > 0) meta.based_on = rest;
    else delete meta.based_on;
    // 본문은 그대로라 해시와 checklist가 유지된다.
    writeDoc(repo, "spec", spec.feature, meta, spec.body);
    cleared.push({ spec: path.relative(repo.root, spec.path), base: spec.base });
  }

  let recorded: ImportResult["recorded"] = "not-recorded";
  if (record) {
    writeProposalSource(repo, source.location);
    recorded = previousSource === undefined ? "added" : "changed";
  } else if (source.kind === "url") recorded = "same";

  return {
    mode,
    path: path.relative(repo.root, file),
    version: checked.version,
    ...(previous !== undefined ? { previous } : {}),
    source,
    recorded,
    ...(previousSource !== undefined ? { previousSource } : {}),
    stale: mode === "unchanged" ? [] : staleDocs(repo, "proposal", undefined),
    cleared,
    warnings,
  };
}

/** 바뀐 항목은 ID로, 문장의 차이는 git diff로 본다. 무엇이 무엇으로 바뀌었는지의 설명은 상위가 따로 남긴다. */
const REVISION_NOTE = "상위에 개정 기록(변경 설명)이 있으면 함께 확인한다. 바뀐 문장은 git diff로 본다";

const MODE_TEXT: Record<ImportResult["mode"], string> = {
  new: "새로 가져왔다",
  update: "같은 체인의 다음 버전으로 갱신했다",
  restart: "체인을 새로 시작했다",
  unchanged: "지금의 기획서와 같다. 쓰지 않았다",
};

export function formatImport(result: ImportResult): string {
  const version = result.previous && result.previous !== result.version ? `${result.previous} → ${result.version}` : result.version;
  const lines = [`기획서: ${result.path} (${MODE_TEXT[result.mode]})`, `버전: ${version}`];
  if (result.source.convertedFrom) lines.push(`GitHub 화면 주소를 raw 주소로 바꿨다: ${result.source.convertedFrom} → ${result.source.location}`);
  switch (result.recorded) {
    case "added":
      lines.push(`출처를 기록했다: .sdd-android/config.yaml의 proposal.source = ${result.source.location}. 다음부터 출처 없이 doc import proposal로 받는다`);
      break;
    case "changed":
      lines.push(`출처 기록을 바꿨다: ${result.previousSource} → ${result.source.location}`);
      break;
    case "same":
      lines.push(`출처: ${result.source.location}`);
      break;
    default:
      lines.push(`로컬 파일이라 출처를 기록하지 않았다: ${result.source.location}`);
      if (result.previousSource) lines.push(`기록된 출처(${result.previousSource})는 그대로다. 다음 가져오기는 그 출처에서 받는다`);
  }
  if (result.mode !== "unchanged") {
    if (result.stale.length === 0) lines.push("뒤처진 문서: 없음");
    else {
      lines.push("뒤처진 문서:");
      for (const stale of result.stale) lines.push(`- ${stale.feature}: ${stale.lower} → ${stale.upper} ${verdictText(stale.verdict)}`);
    }
  }
  if (result.mode === "update" || result.mode === "restart") lines.push(REVISION_NOTE);
  if (result.cleared.length > 0) {
    lines.push("기획서 기준을 비운 spec. feature마다 /spec의 영향 없음 확인으로 의존 항목을 다시 고른다:");
    for (const cleared of result.cleared) {
      const items = cleared.base.items ? `, 의존 항목 ${cleared.base.items.join(", ") || "없음"}` : "";
      lines.push(`- ${cleared.spec} (옛 기준 ${cleared.base.version}${items})`);
    }
  }
  if (result.warnings.length > 0) {
    lines.push("경고:");
    for (const warning of result.warnings) lines.push(`- ${warning}`);
  }
  return lines.join("\n");
}

/** 설치에 이어 한 가져오기의 결과. 실패해도 설치는 그대로라 이유와 다시 할 명령만 남긴다. */
export interface InitImport {
  source: string;
  result?: ImportResult;
  error?: string;
  /** 실패했을 때 다시 실행할 명령. */
  retry?: string;
}

/** `init --proposal`. 새로 설치한 저장소에 기획서를 가져온다. 거부와 네트워크 오류를 모두 결과로 돌려준다. */
export async function importAfterInit(root: string, source: string, options: Pick<ImportOptions, "fetch" | "cwd"> = {}): Promise<InitImport> {
  try {
    return { source, result: await docImport(openRepo(root), source, options) };
  } catch (error) {
    return {
      source,
      error: error instanceof Error ? error.message : String(error),
      retry: retryCommand(root, source, options.cwd ?? process.cwd()),
    };
  }
}

/**
 * 다시 실행할 명령. 어디서 실행해도 같은 저장소와 같은 파일을 가리키게,
 * 대상이 작업 디렉터리가 아니면 `--root`를 붙이고 로컬 파일은 절대 경로로 적는다.
 */
function retryCommand(root: string, source: string, cwd: string): string {
  const quote = (text: string): string => (/\s/.test(text) ? `"${text}"` : text);
  let shown = source.trim();
  try {
    const resolved = resolveSource(source, cwd);
    if (resolved.kind === "file") shown = resolved.location;
  } catch {
    // 출처가 비었으면 받은 그대로 보인다.
  }
  const rootArg = path.resolve(root) === path.resolve(cwd) ? "" : ` --root ${quote(path.resolve(root))}`;
  return `npx sdd-android doc import proposal ${quote(shown)}${rootArg}`;
}

export function formatInitImport(outcome: InitImport): string {
  if (outcome.result) return formatImport(outcome.result);
  return [
    `기획서를 가져오지 못했다: ${outcome.source}`,
    `이유: ${outcome.error}`,
    "설치는 끝났고 출처는 기록하지 않았다. 고친 뒤 다시 실행한다:",
    `  ${outcome.retry}`,
  ].join("\n");
}
