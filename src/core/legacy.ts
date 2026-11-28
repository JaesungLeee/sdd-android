import fs from "node:fs";
import path from "node:path";
import { docPath, hashPath, listFeatures, loadDoc, Refusal, type Repo } from "./repo.js";

/** 0.5 이하의 기획서 이름(prd). upgrade가 새 이름으로 옮긴다. */

export const UPGRADE_HINT = "npx sdd-android@latest upgrade를 실행한다";

/** 옛 이름의 기획서 문서와 해시 파일. 저장소 루트에서 본 경로다. */
export function legacyProposalFiles(repo: Repo): { from: string; to: string }[] {
  const rel = (file: string) => path.relative(repo.root, file);
  const doc = docPath(repo, "proposal");
  const hash = hashPath(repo, "proposal");
  return [
    { from: rel(path.join(path.dirname(doc), "prd.md")), to: rel(doc) },
    { from: rel(path.join(path.dirname(hash), "prd.md.hash")), to: rel(hash) },
  ];
}

export interface LegacyName {
  /** 옛 이름이 남은 곳. 저장소 루트에서 본 경로다. */
  where: string;
  message: string;
}

/** 남은 옛 이름. 남은 문서와 기준은 사슬 판정에 들어가지 않으므로 status, gate, check가 함께 알린다. */
export function legacyNames(repo: Repo): LegacyName[] {
  const found: LegacyName[] = [];
  for (const { from, to } of legacyProposalFiles(repo)) {
    if (fs.existsSync(path.join(repo.root, from))) found.push({ where: from, message: `옛 이름이 남아 있다. 새 이름은 ${to}다. ${UPGRADE_HINT}` });
  }
  for (const feature of listFeatures(repo)) {
    const spec = loadDoc(repo, "spec", feature);
    if (spec?.meta.based_on && Object.hasOwn(spec.meta.based_on, "prd")) {
      found.push({
        where: path.relative(repo.root, spec.path),
        message: `옛 이름이 남아 있다: based_on.prd. 새 이름은 based_on.proposal이다. ${UPGRADE_HINT}`,
      });
    }
  }
  return found;
}

/** 옛 이름의 기획서가 있으면 새 기획서를 쓰지 않는다. 쓰면 두 문서가 함께 남고 upgrade가 옮기지 못한다. */
export function refuseLegacyProposal(repo: Repo): void {
  const left = legacyProposalFiles(repo).find(({ from }) => fs.existsSync(path.join(repo.root, from)));
  if (!left) return;
  // 새 이름도 있으면 upgrade가 옮기지 못한다. 어느 쪽을 남길지는 사람이 정한다.
  const both = fs.existsSync(path.join(repo.root, left.to));
  const next = both ? `새 이름(${left.to})도 있어 upgrade가 옮기지 못한다. 남길 쪽을 정해 다른 쪽을 지운 뒤 다시 실행한다` : `새로 쓰거나 가져오기 전에 ${UPGRADE_HINT}`;
  throw new Refusal(`옛 이름의 기획서가 남아 있다: ${left.from}. ${next}.`);
}
