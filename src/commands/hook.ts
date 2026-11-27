import { importedMessage, proposalSource } from "../core/proposal-source.js";
import { classifyPath, type Repo } from "../core/repo.js";
import { describeReason, stageGate } from "./gate.js";

export interface HookDecision {
  allow: boolean;
  reason?: string;
}

/**
 * 스킬의 쓰기 hook이 부른다. 중단 판정일 때와 출처가 기록된 기획서를 쓸 때 막는다.
 * 확인 필요는 스킬이 시작할 때 한 번 묻고 쓰기 명령의 인자로 넘기므로 여기서는 통과시킨다(PRD SYS-001).
 */
export function hookWrite(repo: Repo, file: string): HookDecision {
  const target = classifyPath(repo, file);
  if (!target) return { allow: true };

  // 출처가 기록된 기획서는 가져오기로만 바꾼다. 판정과 무관하게 막는다.
  const source = target.stage === "proposal" ? proposalSource(repo) : undefined;
  if (source) {
    return { allow: false, reason: `sdd-android: ${importedMessage(source)} 셸 명령으로 써서 피해 가지 말고, 바꿀 내용은 상위의 기획서에 반영하도록 사용자에게 알린다.` };
  }

  const gate = stageGate(repo, target.stage, target.feature);
  if (gate.action !== "block") return { allow: true };

  const reasons = gate.reasons.filter((reason) => reason.action === "block").map(describeReason).join(", ");
  return {
    allow: false,
    reason: `sdd-android: 중단. ${reasons}. 그 문서의 단계를 먼저 다시 실행한다. 다시 시도하거나 셸 명령으로 써서 피해 가지 말고, 막힌 사유를 사용자에게 알린다.`,
  };
}

/** Claude Code의 PreToolUse hook이 읽는 답. 막지 않을 때는 아무것도 내지 않는다. */
export function formatHookOutput(decision: HookDecision): string {
  if (decision.allow) return "";
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: decision.reason,
    },
  });
}
