import fs from "node:fs";
import { judgeChain, type RelationResult } from "../core/chain.js";
import { countTasks, FINAL_ID, parseTasks } from "../core/breakdown.js";
import { checkpointPath } from "../core/checkpoint.js";
import type { DocKind } from "../core/hash.js";
import { legacyNames, type LegacyName } from "../core/legacy.js";
import { proposalSource } from "../core/proposal-source.js";
import { listFeatures, loadDoc, loadDocs, toStates, type LoadedDoc, type Repo } from "../core/repo.js";
import { countPrinciples, parsePrinciples, type PrincipleCount } from "../core/principles.js";
import { countChecks } from "./doc.js";
import { formatLegacy, verdictText } from "./gate.js";

export interface DocSummary {
  status?: string;
  version?: string;
  /** 완료된 뒤 본문이 바뀌었다. */
  unrecorded: boolean;
  error?: string;
}

export interface FeatureStatus {
  name: string;
  docs: Partial<Record<DocKind, DocSummary>>;
  checklist?: { status?: string; checked: number; total: number };
  /** `final`은 마지막 확인 줄이 체크된 것, 곧 구현 완료다. `inProgress`는 체크포인트가 있는 것이다. */
  tasks?: { done: number; total: number; final: boolean; inProgress: boolean };
  relations: RelationResult[];
}

export interface StatusResult {
  project: Partial<Record<DocKind, DocSummary>>;
  /** constitution의 원칙을 무엇이 판정하는지. 도구의 규칙이 아닌 것은 LLM의 감사에 기댄다. */
  principles?: PrincipleCount;
  /** 기획서를 가져오는 출처. 있으면 기획서는 레포 밖에서 만든 것이다. */
  source?: string;
  /** 남은 옛 이름. upgrade가 옮기기 전에는 판정에 들어가지 않는다. */
  legacy?: LegacyName[];
  features: FeatureStatus[];
}

function summarize(doc: LoadedDoc): DocSummary {
  return {
    status: doc.meta.status,
    version: doc.meta.version,
    unrecorded: doc.unrecorded,
    ...(doc.parsed.error ? { error: doc.parsed.error } : {}),
  };
}

/** 어디까지 왔고 무엇이 뒤처졌는지를 답한다(PRD CLI-003). */
export function status(repo: Repo, only?: string): StatusResult {
  const project: StatusResult["project"] = {};
  let principles: PrincipleCount | undefined;
  for (const kind of ["constitution", "proposal"] as const) {
    const doc = loadDoc(repo, kind);
    if (doc) project[kind] = summarize(doc);
    if (doc && kind === "constitution" && !doc.parsed.error) principles = countPrinciples(parsePrinciples(doc.body));
  }

  const features: FeatureStatus[] = [];
  for (const name of only ? [only] : listFeatures(repo)) {
    const docs = loadDocs(repo, name);
    const feature: FeatureStatus = { name, docs: {}, relations: judgeChain(toStates(docs)) };
    for (const kind of ["spec", "blueprint", "breakdown"] as const) {
      const doc = docs[kind];
      if (doc) feature.docs[kind] = summarize(doc);
    }
    const checklist = loadDoc(repo, "checklist", name);
    if (checklist) feature.checklist = { status: checklist.meta.status, ...countChecks(checklist.body) };
    if (docs.breakdown) {
      const tasks = parseTasks(docs.breakdown.body);
      feature.tasks = {
        ...countTasks(tasks),
        final: tasks.some((task) => task.id === FINAL_ID && task.checked),
        inProgress: fs.existsSync(checkpointPath(repo, name)),
      };
    }
    features.push(feature);
  }
  const source = proposalSource(repo);
  const legacy = legacyNames(repo);
  return {
    project,
    ...(principles && principles.total > 0 ? { principles } : {}),
    ...(source ? { source } : {}),
    ...(legacy.length > 0 ? { legacy } : {}),
    features,
  };
}

function describeDoc(kind: string, doc: DocSummary | undefined): string {
  if (!doc) return `${kind}: 없음`;
  const version = doc.version ? ` ${doc.version}` : "";
  const flags = [doc.unrecorded ? "미기록 변경" : "", doc.error ?? ""].filter(Boolean).join(", ");
  return `${kind}: ${doc.status ?? "상태 없음"}${version}${flags ? ` (${flags})` : ""}`;
}

export function formatStatus(result: StatusResult): string {
  const lines: string[] = formatLegacy(result.legacy ?? []);
  if (lines.length > 0) lines.push("");
  lines.push(describeDoc("constitution", result.project.constitution));
  if (result.principles) {
    const { total, tool, audit, unspecified } = result.principles;
    lines.push(`  원칙 ${total}: 도구 검사 ${tool}, 감사 ${audit}${unspecified > 0 ? `, 검사 미지정 ${unspecified}` : ""}`);
  }
  lines.push(describeDoc("proposal", result.project.proposal) + (result.source ? " (가져옴)" : ""));
  if (result.source) lines.push(`  출처: ${result.source}`);
  for (const feature of result.features) {
    lines.push("", `[${feature.name}]`);
    for (const kind of ["spec", "blueprint", "breakdown"] as const) {
      lines.push(`  ${describeDoc(kind, feature.docs[kind])}`);
    }
    if (feature.checklist) {
      const { status: state, checked, total } = feature.checklist;
      lines.push(`  checklist: ${state ?? "상태 없음"} (${checked}/${total})`);
    }
    if (feature.tasks) {
      const state = feature.tasks.final ? " (구현 완료)" : feature.tasks.inProgress ? " (구현 중)" : "";
      lines.push(`  작업: ${feature.tasks.done}/${feature.tasks.total}${state}`);
    }
    for (const relation of feature.relations) {
      if (relation.verdict === "match") continue;
      const kind = relation.gate ? "게이트" : "보고";
      lines.push(`  ${relation.lower} → ${relation.upper}: ${verdictText(relation.verdict)} (${kind})`);
    }
  }
  return lines.join("\n");
}
