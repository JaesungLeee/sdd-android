import fs from "node:fs";
import path from "node:path";
import type { Assets } from "../core/assets.js";
import { LAUNCHER_PATH, markExecutable } from "../core/launcher.js";
import { hashContent, readManifest, writeManifest, type Manifest } from "../core/manifest.js";
import { docPath, hashPath, listFeatures, loadDoc, openRepo, Refusal, writeDoc, type Repo } from "../core/repo.js";
import { skillName } from "../core/skilltext.js";
import { compareVersions, isVersion } from "../core/version.js";
import { coreFiles } from "./init.js";

export interface UpgradeOptions {
  target: string;
  assets: Assets;
  bundlePath: string;
  /** 새 버전. */
  version: string;
  /** 패키지의 `CHANGELOG.md` 내용. */
  changelog?: string;
}

export interface UpgradeResult {
  from: string;
  to: string;
  /** 새 버전으로 바꾼 파일. */
  replaced: string[];
  /** 새로 생긴 파일. */
  added: string[];
  /** 없어져서 다시 만든 파일. */
  restored: string[];
  /** 사용자가 고쳐서 그대로 둔 파일과 옆에 둔 새 버전. */
  kept: { file: string; next: string }[];
  /** 새 버전에서 빠져 지운 파일. */
  removed: string[];
  /** 새 버전에서 빠졌지만 사용자가 고쳐서 남긴 파일. */
  orphaned: string[];
  /** 이름이 바뀌어 옮긴 파일. 기획서와 해시 파일, 스킬과 템플릿이다. 고친 스킬과 템플릿은 `kept`에도 든다. */
  moved: { from: string; to: string }[];
  /** 기준의 이름을 `based_on.prd`에서 `based_on.proposal`로 바꾼 spec. */
  rebased: string[];
  /** 새 이름이 이미 있어 옮기지 못한 것과 그 이유. */
  unmoved: { from: string; to: string; reason: string }[];
  changes: string;
}

/** `CHANGELOG.md`에서 `from`보다 뒤이고 `to`까지인 버전의 항목을 뽑는다. 제목은 `## [0.2.0] - 2026-10-07`이나 `## 0.2.0` 형태다. */
export function changelogBetween(changelog: string, from: string, to: string): string {
  const sections: string[] = [];
  let current: { version: string; lines: string[] } | undefined;
  const flush = () => {
    if (!current || !isVersion(current.version)) return;
    if (isVersion(from) && compareVersions(current.version, from) <= 0) return;
    if (isVersion(to) && compareVersions(current.version, to) > 0) return;
    sections.push(current.lines.join("\n").trimEnd());
  };
  for (const line of changelog.replace(/\r\n?/g, "\n").split("\n")) {
    const heading = /^## \[?(\d+\.\d+\.\d+)\]?/.exec(line);
    if (heading) {
      flush();
      current = { version: heading[1] as string, lines: [line] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  flush();
  return sections.join("\n\n");
}

/**
 * 설치된 파일을 새 버전으로 올린다(PRD CLI-002).
 * 사용자가 고치지 않은 파일은 바꾸고, 고친 파일은 그대로 둔 채 새 버전을 `.new`로 옆에 둔다.
 * 사용자 산출물(`docs/` 아래)과 설정은 건드리지 않는다.
 * 예외는 이름이 바뀐 기획서다. 문서와 해시 파일을 새 이름으로 옮기고 spec의 기준 이름을 바꾼다. 본문은 그대로라 해시가 유지된다.
 */
export function upgrade(options: UpgradeOptions): UpgradeResult {
  const { target } = options;
  const manifest = readManifest(target);
  if (!manifest) throw new Refusal("설치 기록이 없다. 먼저 init으로 설치한다.");
  if (isVersion(manifest.version) && isVersion(options.version) && compareVersions(options.version, manifest.version) < 0) {
    throw new Refusal(`설치된 버전(${manifest.version})이 실행한 버전(${options.version})보다 높다. 낮은 버전으로 내리지 않는다.`);
  }

  const { config } = openRepo(target);
  const { files } = coreFiles({
    assets: options.assets,
    bundlePath: options.bundlePath,
    language: config.language,
    prefix: config.prefix,
  });

  const result: UpgradeResult = {
    from: manifest.version,
    to: options.version,
    replaced: [],
    added: [],
    restored: [],
    kept: [],
    removed: [],
    orphaned: [],
    moved: [],
    rebased: [],
    unmoved: [],
    changes: options.changelog ? changelogBetween(options.changelog, manifest.version, options.version) : "",
  };
  const next: Manifest = { version: options.version, files: {} };
  const write = (rel: string, content: string | Buffer) => {
    const file = path.join(target, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  // 0.4 전에 설치한 저장소의 실행 스크립트는 실행 비트가 없다. 바뀌지 않았어도 준다.
  if (fs.existsSync(path.join(target, LAUNCHER_PATH))) markExecutable(path.join(target, LAUNCHER_PATH));
  const currentHash = (rel: string) => {
    const file = path.join(target, rel);
    return fs.existsSync(file) ? hashContent(fs.readFileSync(file)) : undefined;
  };

  // 이름이 바뀐 설치 파일. 고치지 않았으면 지우고 아래에서 새 이름으로 쓴다. 고쳤으면 사용자의 파일을 새 이름으로 옮긴다.
  const handled = new Set<string>();
  // 여기서 다룬 옛 이름. 아래의 설치 기록 점검에서 다시 알리지 않는다.
  const handledOld = new Set<string>();
  for (const [from, to] of renamedFiles(config.prefix)) {
    const recorded = manifest.files[from];
    const current = currentHash(from);
    const content = files.get(to);
    // 설치 기록에 없는 옛 이름의 파일은 사용자의 것이다. 건드리지 않는다.
    if (!recorded || current === undefined || content === undefined) continue;
    handledOld.add(from);
    const unmodified = recorded.sha256 === current;
    if (currentHash(to) !== undefined) {
      // 새 이름의 파일은 아래에서 여느 설치 파일처럼 다룬다.
      if (unmodified) {
        removeFile(target, from);
        result.removed.push(from);
      } else {
        result.unmoved.push({ from, to, reason: "새 이름의 파일이 이미 있다" });
      }
      continue;
    }
    const incoming = hashContent(content);
    if (unmodified) {
      removeFile(target, from);
      write(to, content);
    } else {
      fs.mkdirSync(path.dirname(path.join(target, to)), { recursive: true });
      fs.renameSync(path.join(target, from), path.join(target, to));
      removeEmptyDir(target, from);
      if (current !== incoming) {
        write(`${to}.new`, content);
        result.kept.push({ file: to, next: `${to}.new` });
      }
    }
    result.moved.push({ from, to });
    next.files[to] = { sha256: incoming };
    handled.add(to);
  }

  for (const [rel, content] of files) {
    if (handled.has(rel)) continue;
    const recorded = manifest.files[rel];
    const incoming = hashContent(content);
    const current = currentHash(rel);
    next.files[rel] = { sha256: incoming };

    if (current === undefined) {
      write(rel, content);
      (recorded ? result.restored : result.added).push(rel);
    } else if (current === incoming) {
      // 이미 새 버전과 같다. 기록만 맞춘다.
    } else if (recorded && current === recorded.sha256) {
      write(rel, content);
      result.replaced.push(rel);
    } else if (recorded && recorded.sha256 === incoming) {
      // 사용자가 고쳤고 새 버전에서는 바뀌지 않았다. 둘 것이 없다.
    } else {
      write(`${rel}.new`, content);
      result.kept.push({ file: rel, next: `${rel}.new` });
    }
  }

  for (const [rel, recorded] of Object.entries(manifest.files)) {
    if (files.has(rel) || handledOld.has(rel)) continue;
    const current = currentHash(rel);
    if (current === undefined) continue;
    if (current === recorded.sha256) {
      removeFile(target, rel);
      result.removed.push(rel);
    } else {
      result.orphaned.push(rel);
    }
  }

  writeManifest(target, next);
  migrateProposal(openRepo(target), result);
  return result;
}

/** 옛 이름에서 새 이름으로 바뀐 설치 파일. 저장소 루트에서 본 경로다. */
function renamedFiles(prefix: string): [string, string][] {
  return [
    [`.claude/skills/${skillName("prd", prefix)}/SKILL.md`, `.claude/skills/${skillName("proposal", prefix)}/SKILL.md`],
    [".sdd-android/templates/prd.md", ".sdd-android/templates/project-proposal.md"],
  ];
}

/** 옛 이름의 기획서 문서와 해시 파일. `check`도 이것으로 남은 것을 찾는다. */
export function legacyProposalFiles(repo: Repo): { from: string; to: string }[] {
  const rel = (file: string) => path.relative(repo.root, file);
  const doc = docPath(repo, "proposal");
  const hash = hashPath(repo, "proposal");
  return [
    { from: rel(path.join(path.dirname(doc), "prd.md")), to: rel(doc) },
    { from: rel(path.join(path.dirname(hash), "prd.md.hash")), to: rel(hash) },
  ];
}

/** 기획서의 옛 이름을 새 이름으로 옮긴다. 문서와 해시 파일은 함께 옮긴다. 하나만 옮기면 미기록 변경이 된다. */
function migrateProposal(repo: Repo, result: UpgradeResult): void {
  const exists = (rel: string) => fs.existsSync(path.join(repo.root, rel));
  const legacy = legacyProposalFiles(repo);
  const pairs = legacy.filter((pair) => exists(pair.from));
  // 새 이름의 문서나 해시 파일이 하나라도 있으면 둘 다 옮기지 않는다. 옛 해시가 다른 문서에 붙지 않게 한다.
  if (pairs.length > 0 && legacy.some((pair) => exists(pair.to))) {
    for (const pair of pairs) result.unmoved.push({ ...pair, reason: "새 이름의 기획서가 이미 있다. 둘을 비교해 하나를 남긴다" });
  } else {
    for (const pair of pairs) {
      fs.mkdirSync(path.dirname(path.join(repo.root, pair.to)), { recursive: true });
      fs.renameSync(path.join(repo.root, pair.from), path.join(repo.root, pair.to));
      result.moved.push(pair);
    }
  }

  for (const feature of listFeatures(repo)) {
    const spec = loadDoc(repo, "spec", feature);
    const bases = spec?.meta.based_on;
    if (!spec || spec.parsed.error || !bases || !Object.hasOwn(bases, "prd")) continue;
    const where = path.relative(repo.root, spec.path);
    if (Object.hasOwn(bases, "proposal")) {
      result.unmoved.push({ from: `${where} based_on.prd`, to: "based_on.proposal", reason: "based_on.proposal이 이미 있다" });
      continue;
    }
    // 키의 순서를 지킨다. frontmatter만 다시 쓰고 본문은 그대로다.
    const renamed = Object.fromEntries(Object.entries(bases).map(([name, base]) => [name === "prd" ? "proposal" : name, base]));
    writeDoc(repo, "spec", feature, { ...spec.meta, based_on: renamed }, spec.body);
    result.rebased.push(where);
  }
}

function removeFile(root: string, rel: string): void {
  fs.rmSync(path.join(root, rel));
  removeEmptyDir(root, rel);
}

function removeEmptyDir(root: string, rel: string): void {
  const dir = path.dirname(path.join(root, rel));
  if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
}

export function formatUpgrade(result: UpgradeResult): string {
  const lines: string[] = [];
  lines.push(result.from === result.to ? `sdd-android ${result.to}: 설치된 파일을 점검했다.` : `sdd-android ${result.from} → ${result.to}`);
  if (result.changes) lines.push("", result.changes, "");
  const section = (title: string, items: string[]) => {
    if (items.length === 0) return;
    lines.push(title, ...items.map((item) => `- ${item}`));
  };
  section("바꾼 파일:", result.replaced);
  section("새 파일:", result.added);
  section("다시 만든 파일(없어져 있었다):", result.restored);
  section("지운 파일(새 버전에 없다):", result.removed);
  section("고친 파일이라 그대로 뒀다. 새 버전을 옆에 뒀으니 직접 합친 뒤 .new를 지운다:", result.kept.map((kept) => `${kept.file} (새 버전: ${kept.next})`));
  section("새 버전에 없지만 고친 파일이라 남겼다:", result.orphaned);
  section("이름이 바뀌어 옮겼다:", result.moved.map((moved) => `${moved.from} → ${moved.to}`));
  section("spec의 기준 이름을 based_on.proposal로 바꿨다:", result.rebased);
  section("이름이 바뀌었지만 옮기지 못했다. 직접 정리한 뒤 다시 upgrade를 실행한다:", result.unmoved.map((item) => `${item.from} → ${item.to} (${item.reason})`));
  if (lines.length === 1) lines.push("바뀐 파일이 없다.");
  return lines.join("\n");
}
