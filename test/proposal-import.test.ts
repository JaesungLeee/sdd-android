import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { check } from "../src/commands/check.js";
import { docChanges, docChecklist, docComplete, docConfirm, docNew, docRestore, docRevise, staleDocs } from "../src/commands/doc.js";
import { formatGate, stageGate } from "../src/commands/gate.js";
import { hookWrite } from "../src/commands/hook.js";
import { docImport, formatImport } from "../src/commands/proposal-import.js";
import { status } from "../src/commands/status.js";
import { judgeChain } from "../src/core/chain.js";
import { proposalSource, resolveSource } from "../src/core/proposal-source.js";
import { docFileName, docPath, hashPath, loadDoc, loadDocs, openRepo, Refusal, toStates, type Repo } from "../src/core/repo.js";
import type { Fetch } from "../src/openapi/spec.js";

const TEMPLATES: Record<string, string> = {
  proposal: "# 기획서\n\n머리말\n\n### [CLI-001] 설치\n\n설치한다.\n",
  spec: "# 스펙\n\n요구사항\n",
  checklist: "# 체크리스트\n\n- [ ] 요구사항이 검증 가능하다\n",
};

const URL_V = "https://example.com/wiki/project-proposal.md";

let repo: Repo;
let served: Record<string, string>;
let requested: string[];
let day = 1;
const next = () => ({ today: `2026-11-${String(day++).padStart(2, "0")}` });

const fakeFetch: Fetch = async (url) => {
  requested.push(url);
  const text = served[url];
  return text === undefined ? { ok: false, status: 404, text: async () => "" } : { ok: true, status: 200, text: async () => text };
};

interface Rev {
  version: string;
  date: string;
  items?: Record<string, string>;
}

function body(texts: { one?: string; two?: string; three?: string } = {}): string {
  return [
    "# 기획서: 예약",
    "",
    "머리말",
    "",
    "### [CLI-001] 설치",
    "",
    texts.one ?? "설치한다.",
    "",
    "### [CLI-002] 갱신",
    "",
    texts.two ?? "갱신한다.",
    "",
    "### [CLI-003] 알림",
    "",
    texts.three ?? "알린다.",
    "",
  ].join("\n");
}

function proposal(version: string, revisions: Rev[], text: string = body(), extra = ""): string {
  const lines = ["---", `version: ${version}`, "status: created", "created: 2026-10-01", `updated: ${revisions.at(-1)?.date ?? "2026-10-01"}`, "revisions:"];
  for (const revision of revisions) {
    lines.push(`  - version: ${revision.version}`, `    date: ${revision.date}`);
    if (revision.items) {
      const items = Object.entries(revision.items).map(([id, grade]) => `${id === "*" ? '"*"' : id}: ${grade}`);
      lines.push(`    items: { ${items.join(", ")} }`);
    }
  }
  return [...lines, ...(extra ? [extra] : []), "---", text].join("\n");
}

const R1: Rev = { version: "1.0.0", date: "2026-10-01" };
const V1 = proposal("1.0.0", [R1]);

function serve(text: string, url = URL_V): void {
  served[url] = text;
}

async function importFrom(text: string, options: { restart?: boolean } = {}) {
  serve(text);
  return docImport(repo, URL_V, { fetch: fakeFetch, ...options });
}

function completeSpec(feature: string, depends?: string[]): void {
  docNew(repo, "spec", feature, next());
  const file = docPath(repo, "checklist", feature);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/- \[ \]/g, "- [x]"));
  docChecklist(repo, feature);
  docComplete(repo, "spec", feature, { ...next(), depends });
}

function verdict(feature: string): string | undefined {
  return judgeChain(toStates(loadDocs(repo, feature))).find((result) => result.upper === "proposal")?.verdict;
}

function configText(): string {
  return fs.readFileSync(path.join(repo.root, ".sdd-android", "config.yaml"), "utf8");
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(Refusal);
    return (error as Error).message;
  }
  throw new Error("거부되지 않았다");
}

beforeEach(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sdd-android-import-"));
  fs.mkdirSync(path.join(root, ".sdd-android", "templates"), { recursive: true });
  fs.writeFileSync(path.join(root, ".sdd-android", "config.yaml"), "# 팀 설정\nlanguage: ko\ndocs_dir: docs # 산출물\n");
  fs.writeFileSync(path.join(root, ".sdd-android", "manifest.json"), JSON.stringify({ version: "0.5.0", files: {} }));
  for (const [name, text] of Object.entries(TEMPLATES)) {
    fs.writeFileSync(path.join(root, ".sdd-android", "templates", docFileName(name)), text);
  }
  repo = openRepo(root);
  served = {};
  requested = [];
  day = 1;
});

describe("새로 가져오기", () => {
  it("받은 기획서를 저장하고 해시를 기록한다. check가 통과하고 미기록 변경이 없다", async () => {
    const result = await importFrom(V1);
    expect(result).toMatchObject({ mode: "new", version: "1.0.0", recorded: "added", path: "docs/project-proposal.md" });
    expect(fs.readFileSync(docPath(repo, "proposal"), "utf8")).toBe(V1);
    expect(fs.readFileSync(hashPath(repo, "proposal"), "utf8")).toMatch(/^version 1\.0\.0\n\* /);
    expect(loadDoc(repo, "proposal")?.unrecorded).toBe(false);
    expect(status(repo).project.proposal).toMatchObject({ status: "created", version: "1.0.0", unrecorded: false });
    expect(check(repo).ok).toBe(true);
  });

  it("URL 출처를 기록하고 설정의 주석과 다른 키를 그대로 둔다. 다음 가져오기의 기본값이 된다", async () => {
    await importFrom(V1);
    expect(proposalSource(repo)).toBe(URL_V);
    expect(configText()).toContain("# 팀 설정");
    expect(configText()).toContain("docs_dir: docs # 산출물");

    serve(proposal("1.1.0", [R1, { version: "1.1.0", date: "2026-10-05", items: { "CLI-001": "minor" } }], body({ one: "설치하고 알린다." })));
    const again = await docImport(repo, undefined, { fetch: fakeFetch });
    expect(again).toMatchObject({ mode: "update", previous: "1.0.0", version: "1.1.0", recorded: "same" });
    expect(requested).toEqual([URL_V, URL_V]);
  });

  it("출처가 없고 기록도 없으면 거부한다", async () => {
    expect(await refusal(docImport(repo, undefined, { fetch: fakeFetch }))).toMatch(/출처가 없다/);
  });

  it("받지 못하면 거부하고 아무것도 쓰지 않는다", async () => {
    expect(await refusal(docImport(repo, URL_V, { fetch: fakeFetch }))).toMatch(/HTTP 404/);
    expect(fs.existsSync(docPath(repo, "proposal"))).toBe(false);
    expect(proposalSource(repo)).toBeUndefined();
  });

  it("로컬 파일 출처는 기록하지 않는다", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sdd-android-src-"));
    fs.writeFileSync(path.join(dir, "proposal.md"), V1);
    const result = await docImport(repo, "proposal.md", { cwd: dir });
    expect(result).toMatchObject({ mode: "new", recorded: "not-recorded", source: { kind: "file", location: path.join(dir, "proposal.md") } });
    expect(proposalSource(repo)).toBeUndefined();
    expect(formatImport(result)).toContain("로컬 파일이라 출처를 기록하지 않았다");
  });

  it("URL 출처를 기록했던 레포에서 로컬 파일로 받으면 기록된 출처가 그대로라고 알린다", async () => {
    await importFrom(V1);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sdd-android-src-"));
    fs.writeFileSync(path.join(dir, "proposal.md"), V1);
    const result = await docImport(repo, "proposal.md", { cwd: dir });
    expect(result).toMatchObject({ mode: "unchanged", recorded: "not-recorded", previousSource: URL_V });
    expect(proposalSource(repo)).toBe(URL_V);
    expect(formatImport(result)).toContain(`기록된 출처(${URL_V})는 그대로다`);
  });

  it("값이 빈 proposal: 키가 남은 설정에도 출처를 기록한다", async () => {
    const file = path.join(repo.root, ".sdd-android", "config.yaml");
    fs.writeFileSync(file, `${configText()}proposal:\n`);
    expect(check(repo).problems.filter((problem) => problem.message.includes("proposal"))).toEqual([]);
    expect((await importFrom(V1)).recorded).toBe("added");
    expect(proposalSource(repo)).toBe(URL_V);
    expect(configText()).toContain("# 팀 설정");
    expect(check(repo).ok).toBe(true);
  });

  it("proposal이 묶음이 아니면 아무것도 쓰기 전에 거부하고, check가 오류로 알린다", async () => {
    const file = path.join(repo.root, ".sdd-android", "config.yaml");
    fs.writeFileSync(file, `${configText()}proposal: ${URL_V}\n`);
    expect(check(repo).problems).toContainEqual(expect.objectContaining({ level: "error", message: expect.stringContaining("proposal이 키와 값의 묶음이 아니다") }));
    expect(await refusal(importFrom(V1))).toMatch(/proposal이 키와 값의 묶음이 아니다.*아무것도 쓰지 않았다/s);
    expect(fs.existsSync(docPath(repo, "proposal"))).toBe(false);
    expect(fs.existsSync(hashPath(repo, "proposal"))).toBe(false);
  });

  it("frontmatter에 주석이 있는 위키 템플릿 모양의 파일을 바이트 그대로 저장한다. CRLF만 LF로 바꾼다", async () => {
    const wiki = [
      "---",
      "# 이 블록은 위키의 CI가 검사한다",
      "version: 1.0.0 # 확정 버전",
      "status: created",
      "created: 2026-10-01",
      "updated: 2026-10-01",
      "revisions:",
      "  # 개정마다 한 줄",
      "  - version: 1.0.0",
      "    date: 2026-10-01",
      "---",
      body(),
    ].join("\n");
    await importFrom(wiki.replace(/\n/g, "\r\n"));
    expect(fs.readFileSync(docPath(repo, "proposal"), "utf8")).toBe(wiki);
    expect(check(repo).ok).toBe(true);
  });
});

describe("받은 기획서의 검사", () => {
  it("0.x 버전은 받지 않는다", async () => {
    const draft = proposal("0.3.0", [{ version: "0.3.0", date: "2026-10-01" }]);
    expect(await refusal(importFrom(draft))).toMatch(/1\.0\.0보다 낮다/);
  });

  it("이력 앞의 0.x 개정 기록은 받는다", async () => {
    const text = proposal("1.1.0", [
      { version: "0.1.0", date: "2026-09-01" },
      { version: "0.2.0", date: "2026-09-10", items: { "CLI-001": "minor" } },
      { version: "1.0.0", date: "2026-10-01", items: { "*": "major" } },
      { version: "1.1.0", date: "2026-10-05", items: { "CLI-002": "minor" } },
    ]);
    expect((await importFrom(text)).mode).toBe("new");
    expect(check(repo).ok).toBe(true);
  });

  it("첫 개정 기록의 빈 items는 받는다", async () => {
    expect((await importFrom(proposal("1.0.0", [{ ...R1, items: {} }]))).mode).toBe("new");
    expect(check(repo).ok).toBe(true);
  });

  it("항목 안에 다른 항목의 제목이 있으면 거부한다", async () => {
    const nested = proposal("1.0.0", [R1], body({ one: "설치한다.\n\n#### [CLI-004] 설치 확인\n\n확인한다." }));
    expect(await refusal(importFrom(nested))).toMatch(/항목 안에 다른 항목의 제목이 있다: CLI-004/);
    expect(fs.existsSync(docPath(repo, "proposal"))).toBe(false);
  });

  it("여러 문제를 한 번에 알리고 아무것도 쓰지 않는다", async () => {
    const text = [
      "---",
      "version: 1.1.0",
      "status: draft",
      "created: 2026/10/01",
      "updated: 2026-10-02",
      "owner: wiki",
      "revisions:",
      "  - version: 1.0.0",
      "    date: 2026-10-01",
      "  - version: 1.1.0",
      "    date: 2026-10-02",
      "    items: { CLI-001: major, bad: huge }",
      "---",
      body() + "\n### [CLI-001] 또 설치\n\n겹친다.\n",
    ].join("\n");
    const message = await refusal(importFrom(text));
    for (const expected of ["owner", "status가 created가 아니다", "created가 YYYY-MM-DD", "항목 ID가 형식에 맞지 않는다: bad", "등급이 아니다: bad=huge", "등급대로 오르지 않았다", "항목 ID가 중복됐다: CLI-001"]) {
      expect(message).toContain(expected);
    }
    expect(fs.existsSync(docPath(repo, "proposal"))).toBe(false);
    expect(fs.existsSync(hashPath(repo, "proposal"))).toBe(false);
    expect(proposalSource(repo)).toBeUndefined();
  });

  it("빠진 키, 비어 있는 개정 items, 마지막 기록과 다른 version을 알린다", async () => {
    const text = proposal("1.2.0", [R1, { version: "1.1.0", date: "2026-10-02" }]).replace("created: 2026-10-01\n", "");
    const message = await refusal(importFrom(text));
    expect(message).toContain("없는 키가 있다: created");
    expect(message).toContain("revisions[1]에 바뀐 항목과 등급(items)이 없다");
    expect(message).toContain("마지막 항목(1.1.0)과 다르다");
  });
});

describe("같은 체인의 갱신", () => {
  beforeEach(async () => {
    await importFrom(V1);
    completeSpec("install", ["CLI-001"]);
    completeSpec("update", ["CLI-002"]);
    completeSpec("notify", ["CLI-003"]);
  });

  it("의존 항목의 등급대로 spec이 뒤처진다", async () => {
    const v2 = proposal(
      "2.0.0",
      [R1, { version: "2.0.0", date: "2026-10-05", items: { "CLI-001": "minor", "CLI-002": "major" } }],
      body({ one: "설치하고 알린다.", two: "갱신을 다시 정의한다." }),
    );
    const result = await importFrom(v2);
    expect(result).toMatchObject({ mode: "update", previous: "1.0.0", version: "2.0.0", warnings: [] });
    expect(verdict("install")).toBe("behind-minor");
    expect(verdict("update")).toBe("behind-major");
    expect(verdict("notify")).toBe("match");
    expect(result.stale.map((stale) => [stale.feature, stale.verdict])).toEqual([
      ["install", "behind-minor"],
      ["update", "behind-major"],
    ]);
    expect(formatImport(result)).toContain("install: spec → proposal MINOR 뒤처짐");
    expect(check(repo).ok).toBe(true);
  });

  it("바뀐 항목이 새 개정 기록에 없으면 경고한다", async () => {
    const text = proposal("1.1.0", [R1, { version: "1.1.0", date: "2026-10-05", items: { "CLI-001": "minor" } }], body({ one: "설치하고 알린다.", three: "몰래 바꿨다." }));
    const result = await importFrom(text);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("CLI-003");
  });

  it("같은 버전, 같은 본문이면 쓰지 않는다", async () => {
    const before = fs.readFileSync(docPath(repo, "proposal"), "utf8");
    const result = await importFrom(V1.replace("revisions:", "# 주석만 다르다\nrevisions:"));
    expect(result).toMatchObject({ mode: "unchanged", stale: [] });
    expect(fs.readFileSync(docPath(repo, "proposal"), "utf8")).toBe(before);
  });

  it("같은 버전, 같은 본문인데 개정 기록이 다르면 쓰지 않고 경고한다", async () => {
    const before = fs.readFileSync(docPath(repo, "proposal"), "utf8");
    const result = await importFrom(proposal("1.0.0", [{ version: "1.0.0", date: "2026-10-02" }]));
    expect(result.mode).toBe("unchanged");
    expect(result.warnings).toEqual([expect.stringContaining("개정 기록(revisions)이 지금의 기획서와 다르다")]);
    expect(fs.readFileSync(docPath(repo, "proposal"), "utf8")).toBe(before);
  });

  it("같은 버전인데 본문이 다르면 거부한다", async () => {
    const message = await refusal(importFrom(proposal("1.0.0", [R1], body({ one: "다르다." }))));
    expect(message).toMatch(/같은 버전\(1\.0\.0\)인데 본문이 다르다/);
    expect(message).toContain(`받은 곳: ${URL_V}`);
  });

  it("낮은 버전은 거부한다", async () => {
    await importFrom(proposal("1.1.0", [R1, { version: "1.1.0", date: "2026-10-05", items: { "CLI-001": "minor" } }], body({ one: "바꿨다." })));
    const message = await refusal(importFrom(V1));
    expect(message).toMatch(/낮다/);
    expect(message).toContain("--restart");
    expect(message).toContain(`받은 곳: ${URL_V}`);
  });

  it("레포 안에서 고친 기획서는 --restart여도 거부한다", async () => {
    const file = docPath(repo, "proposal");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("설치한다.", "레포에서 고쳤다."));
    const text = proposal("1.1.0", [R1, { version: "1.1.0", date: "2026-10-05", items: { "CLI-001": "minor" } }], body({ one: "바꿨다." }));
    expect(await refusal(importFrom(text))).toMatch(/레포 안에서 고쳐졌다/);
    expect(await refusal(importFrom(text))).not.toContain("받은 곳");
    expect(await refusal(importFrom(text, { restart: true }))).toMatch(/레포 안에서 고쳐졌다/);
  });

  it("--restart 뒤에 완료나 개정이 의존 항목 없이 기준을 걸면 경고한다", async () => {
    docNew(repo, "spec", "draft", next());
    const other = proposal("1.1.0", [{ version: "1.0.0", date: "2026-09-01" }, { version: "1.1.0", date: "2026-10-05", items: { "CLI-001": "minor" } }], body({ one: "다른 체인." }));
    await importFrom(other, { restart: true });
    const verify = (feature: string) => {
      const file = docPath(repo, "checklist", feature);
      fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/- \[ \]/g, "- [x]"));
      docChecklist(repo, feature);
    };
    const reviseSpec = (feature: string, depends?: string[]) => {
      const file = docPath(repo, "spec", feature);
      fs.writeFileSync(file, `${fs.readFileSync(file, "utf8")}\n더했다.\n`);
      verify(feature);
      return docRevise(repo, "spec", feature, { ...next(), grade: "minor", ...(depends ? { depends } : {}) });
    };

    verify("draft");
    const completed = docComplete(repo, "spec", "draft", next());
    expect(completed.warnings).toEqual([expect.stringMatching(/의존 항목 없이 기획서 전체를 기준으로 걸었다.*doc confirm spec draft --depends/)]);
    expect(loadDoc(repo, "spec", "draft")?.meta.based_on?.proposal).toEqual({ version: "1.1.0" });

    expect(reviseSpec("update").warnings).toEqual([expect.stringContaining("doc confirm spec update --depends")]);
    expect(reviseSpec("notify", ["CLI-003"]).warnings).toBeUndefined();
    // 이미 걸린 기준을 다시 개정할 때는 알리지 않는다.
    expect(reviseSpec("update").warnings).toBeUndefined();
  });

  it("다른 체인은 거부하고, --restart면 spec의 기획서 기준을 비운다. 의존 항목을 다시 걸 수 있다", async () => {
    const other = proposal("1.1.0", [{ version: "1.0.0", date: "2026-09-01" }, { version: "1.1.0", date: "2026-10-05", items: { "CLI-001": "minor" } }], body({ one: "다른 체인." }));
    const message = await refusal(importFrom(other));
    expect(message).toMatch(/잇지 않는다.*--restart/s);
    expect(message).toContain(`받은 곳: ${URL_V}`);
    expect(loadDoc(repo, "proposal")?.meta.version).toBe("1.0.0");

    const result = await importFrom(other, { restart: true });
    expect(result.mode).toBe("restart");
    expect(result.cleared.map((cleared) => cleared.spec).sort()).toEqual([
      "docs/specs/install/spec.md",
      "docs/specs/notify/spec.md",
      "docs/specs/update/spec.md",
    ]);
    expect(result.cleared.find((cleared) => cleared.spec.includes("install"))?.base).toEqual({ version: "1.0.0", items: ["CLI-001"] });
    expect(loadDoc(repo, "spec", "install")?.meta.based_on?.proposal).toBeUndefined();
    expect(loadDoc(repo, "spec", "install")?.unrecorded).toBe(false);
    expect(verdict("install")).toBe("base-missing");
    expect(check(repo).ok).toBe(true);

    expect(() => docConfirm(repo, "spec", "install")).toThrow(/기획서 기준이 비어 있다.*--depends/);
    expect(loadDoc(repo, "spec", "install")?.meta.based_on?.proposal).toBeUndefined();
    expect(docConfirm(repo, "spec", "install", { depends: ["CLI-002"] })).toEqual({ updated: ["proposal"], depends: ["CLI-002"] });
    expect(loadDoc(repo, "spec", "install")?.meta.based_on?.proposal).toEqual({ version: "1.1.0", items: ["CLI-002"] });
    expect(verdict("install")).toBe("match");
    expect(check(repo).ok).toBe(true);

    // 의존하는 항목이 없으면 빈 목록으로 기준만 건다. 항목 밖(*)의 개정에만 뒤처진다.
    const unrelated = result.cleared.map((cleared) => cleared.spec).find((spec) => !spec.includes("install")) as string;
    const feature = unrelated.split("/")[2] as string;
    expect(docConfirm(repo, "spec", feature, { depends: [] })).toEqual({ updated: ["proposal"], depends: [] });
    expect(loadDoc(repo, "spec", feature)?.meta.based_on?.proposal).toEqual({ version: "1.1.0", items: [] });
    expect(check(repo).ok).toBe(true);
  });
});

describe("작성 중인 기획서", () => {
  it("draft가 있으면 거부하고 --restart면 덮어쓴다", async () => {
    docNew(repo, "proposal", undefined, next());
    expect(await refusal(importFrom(V1))).toMatch(/draft/);
    expect(loadDoc(repo, "proposal")?.meta.status).toBe("draft");
    expect((await importFrom(V1, { restart: true })).mode).toBe("restart");
    expect(loadDoc(repo, "proposal")?.meta.version).toBe("1.0.0");
  });
});

describe("GitHub 주소", () => {
  it("blob과 raw 화면 주소를 raw 주소로 바꾸고 쿼리와 해시를 지운다", () => {
    expect(resolveSource("https://github.com/gguk/wiki/blob/main/proposal/project-proposal.md?plain=1#L3")).toMatchObject({
      kind: "url",
      location: "https://raw.githubusercontent.com/gguk/wiki/main/proposal/project-proposal.md",
      convertedFrom: "https://github.com/gguk/wiki/blob/main/proposal/project-proposal.md?plain=1#L3",
    });
    expect(resolveSource("https://github.com/gguk/wiki/raw/refs/heads/main/a.md").location).toBe(
      "https://raw.githubusercontent.com/gguk/wiki/refs/heads/main/a.md",
    );
    for (const page of ["http://github.com/gguk/wiki/blob/main/a.md", "https://www.github.com/gguk/wiki/blob/main/a.md", "HTTPS://GitHub.com/gguk/wiki/raw/main/a.md"]) {
      expect(resolveSource(page).location).toBe("https://raw.githubusercontent.com/gguk/wiki/main/a.md");
    }
    expect(resolveSource("https://example.com/a.md?token=1")).toEqual({ kind: "url", given: "https://example.com/a.md?token=1", location: "https://example.com/a.md?token=1" });
  });

  it("바꾼 raw 주소에서 받고 그것을 기록한다", async () => {
    const raw = "https://raw.githubusercontent.com/gguk/wiki/main/proposal/project-proposal.md";
    serve(V1, raw);
    const result = await docImport(repo, "https://github.com/gguk/wiki/blob/main/proposal/project-proposal.md", { fetch: fakeFetch });
    expect(requested).toEqual([raw]);
    expect(proposalSource(repo)).toBe(raw);
    expect(formatImport(result)).toContain("raw 주소로 바꿨다");
  });

  it("받은 내용이 형식에 맞지 않으면 실제로 받은 주소를 알린다", async () => {
    const page = "https://github.com/gguk/wiki/blob/main/README.md";
    const raw = "https://raw.githubusercontent.com/gguk/wiki/main/README.md";
    serve("# 위키\n", raw);
    const message = await refusal(docImport(repo, page, { fetch: fakeFetch }));
    expect(message).toContain("frontmatter가 없다");
    expect(message).toContain(`받은 곳: ${raw} (${page}에서 바꾼 주소)`);
  });
});

describe("출처가 기록된 레포", () => {
  beforeEach(async () => {
    await importFrom(V1);
  });

  it("레포 안에서 기획서를 쓰는 명령을 거부한다", () => {
    fs.writeFileSync(docPath(repo, "proposal"), fs.readFileSync(docPath(repo, "proposal"), "utf8").replace("설치한다.", "고쳤다."));
    expect(() => docRevise(repo, "proposal", undefined, { ...next(), grades: { "CLI-001": "minor" } })).toThrow(/출처가 기록된 기획서다\(https:\/\/example\.com/);
    fs.rmSync(docPath(repo, "proposal"));
    expect(() => docNew(repo, "proposal", undefined, next())).toThrow(/proposal\.source를 지운다/);
  });

  it("작성 중인 기획서의 완료와 되돌리기를 거부하고, 바뀐 항목 보기는 허용한다", () => {
    expect(docChanges(repo, "proposal", undefined)).toMatchObject({ dirty: false });
    fs.writeFileSync(docPath(repo, "proposal"), "---\nstatus: draft\ncreated: 2026-11-01\nupdated: 2026-11-01\n---\n# 기획서\n");
    expect(() => docComplete(repo, "proposal", undefined, next())).toThrow(/출처가 기록된 기획서다/);
    expect(() => docRestore(repo, "proposal", undefined)).toThrow(/출처가 기록된 기획서다/);
  });

  it("hook이 기획서 쓰기를 막는다. 다른 문서는 막지 않는다", () => {
    expect(hookWrite(repo, docPath(repo, "proposal"))).toMatchObject({ allow: false, reason: expect.stringContaining("doc import proposal") });
    expect(hookWrite(repo, docPath(repo, "spec", "login"))).toEqual({ allow: true });
  });

  it("gate와 status가 출처를 보인다", () => {
    const gate = stageGate(repo, "proposal");
    expect(gate.source).toBe(URL_V);
    expect(formatGate([gate])).toBe(`- proposal: 통과 (개정) — 출처: ${URL_V} (가져오기)`);
    expect(status(repo).source).toBe(URL_V);
  });

  it("proposal.source가 http(s) 주소가 아니면 check가 오류로 알린다", () => {
    const file = path.join(repo.root, ".sdd-android", "config.yaml");
    fs.writeFileSync(file, configText().replace(URL_V, "../wiki/project-proposal.md"));
    expect(check(repo).problems).toContainEqual(expect.objectContaining({ level: "error", message: expect.stringContaining("proposal.source가 http(s) 주소가 아니다") }));
  });
});

describe("출처가 없는 레포", () => {
  // 새로 쓰기와 개정의 흐름 전체는 test/doc.test.ts가 본다.
  it("기획서 쓰기를 막지 않고 gate에 출처가 없다", () => {
    docNew(repo, "proposal", undefined, next());
    expect(hookWrite(repo, docPath(repo, "proposal"))).toEqual({ allow: true });
    expect(stageGate(repo, "proposal").source).toBeUndefined();
    expect(staleDocs(repo, "proposal", undefined)).toEqual([]);
  });
});

describe("본문의 취소선", () => {
  it("거부하지 않고 저장한 뒤 상위에서 고치라고 경고한다. check도 경고한다", async () => {
    const result = await importFrom(proposal("1.0.0", [R1], body({ one: "~~수동으로~~ 설치한다." })));
    expect(result.mode).toBe("new");
    expect(result.warnings).toEqual([expect.stringMatching(/취소선이 있다: "~~수동으로~~".*상위의 기획서에서 고친다$/)]);
    expect(formatImport(result)).toContain("경고:\n- 본문에 취소선이 있다");
    const { ok, problems } = check(repo);
    expect(ok).toBe(true);
    expect(problems).toContainEqual({ level: "warn", where: "docs/project-proposal.md", message: expect.stringContaining("취소선") });
  });

  it("주석과 코드 블록 안의 취소선은 알리지 않는다", async () => {
    const result = await importFrom(proposal("1.0.0", [R1], body({ one: "<!-- ~~옛 값~~ -->\n\n```\n~~예시~~\n```\n\n하루 3~5개를 설치한다." })));
    expect(result.warnings).toEqual([]);
  });
});

describe("상위의 개정 기록 안내", () => {
  const NOTE = "상위에 개정 기록(변경 설명)이 있으면 함께 확인한다";
  const V2 = proposal("1.1.0", [R1, { version: "1.1.0", date: "2026-10-05", items: { "CLI-001": "minor" } }], body({ one: "설치하고 알린다." }));

  it("새로 가져오면 알리지 않는다", async () => {
    expect(formatImport(await importFrom(V1))).not.toContain(NOTE);
  });

  it("같은 체인으로 갱신하면 알린다", async () => {
    await importFrom(V1);
    const result = await importFrom(V2);
    expect(result.mode).toBe("update");
    expect(formatImport(result)).toContain(`${NOTE}. 바뀐 문장은 git diff로 본다`);
  });

  it("체인을 새로 시작하면 알린다", async () => {
    await importFrom(V1);
    const other = proposal("1.1.0", [{ version: "1.0.0", date: "2026-09-01" }, { version: "1.1.0", date: "2026-10-05", items: { "CLI-001": "minor" } }], body({ one: "다른 체인." }));
    const result = await importFrom(other, { restart: true });
    expect(result.mode).toBe("restart");
    expect(formatImport(result)).toContain(NOTE);
  });

  it("같은 것이면 알리지 않는다", async () => {
    await importFrom(V1);
    const result = await importFrom(V1);
    expect(result.mode).toBe("unchanged");
    expect(formatImport(result)).not.toContain(NOTE);
  });
});
