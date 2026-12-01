export const ITEM_ID_PATTERN = /^[A-Z]{1,5}-\d{3}$/;

const HEADING = /^(#{1,6})\s+(.*)$/;
const ITEM_HEADING = /^\[([A-Z]{1,5}-\d{3})\]/;
const FENCE = /^\s*(```|~~~)/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;

export interface ItemSplit {
  /** 항목 ID에서 그 항목의 본문(제목 줄 포함)으로. */
  items: Map<string, string>;
  /** 어느 항목에도 속하지 않는 부분. */
  outside: string;
  /** 두 번 이상 나온 항목 ID. */
  duplicates: string[];
  /** 두 번 이상 나온 항목 ID에서, 문서에 나온 순서대로의 본문. 병합으로 번호가 겹쳤을 때 어느 쪽이 들어온 것인지 가리는 데 쓴다. */
  occurrences: Map<string, string[]>;
  /** 다른 항목 안에 있어 항목으로 세지 않은 항목 제목의 ID. 그 내용은 바깥 항목에 든다. */
  nested: string[];
}

/**
 * 본문을 항목과 항목 밖으로 나눈다.
 * 항목은 `### [CLI-001] 이름` 같은 제목부터 같은 수준이거나 더 높은 수준의 다음 제목 전까지다.
 * 코드 블록 안의 제목은 제목으로 보지 않는다.
 * 항목 끝의 구분선(`---`)은 항목 밖으로 친다. 장의 마지막 항목 뒤에 새 항목을 더해도
 * 앞 항목이 바뀐 것으로 계산되지 않게 하기 위해서다.
 */
export function splitItems(body: string): ItemSplit {
  const items = new Map<string, string[]>();
  const all = new Map<string, string[][]>();
  const outside: string[] = [];
  const duplicates = new Set<string>();
  const nested: string[] = [];

  let current: { id: string; level: number; lines: string[] } | null = null;
  let fence: string | null = null;

  const close = () => {
    if (!current) return;
    const { lines } = current;
    const rules: string[] = [];
    while (lines.length > 0 && (lines[lines.length - 1] === "" || RULE.test(lines[lines.length - 1] ?? ""))) {
      const line = lines.pop() as string;
      if (line !== "") rules.unshift(line);
    }
    outside.push(...rules);
    current = null;
  };

  for (const line of body.replace(/\r\n?/g, "\n").split("\n")) {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      if (fence === null) fence = fenceMatch[1] ?? null;
      else if (fence === fenceMatch[1]) fence = null;
    }

    const heading = fence === null && !fenceMatch ? HEADING.exec(line) : null;
    if (heading) {
      const level = (heading[1] ?? "").length;
      if (current && level <= current.level) close();
      const item = ITEM_HEADING.exec(heading[2] ?? "");
      if (item && current) nested.push(item[1] as string);
      if (item && !current) {
        const id = item[1] as string;
        if (items.has(id)) duplicates.add(id);
        current = { id, level, lines: [] };
        items.set(id, current.lines);
        all.set(id, [...(all.get(id) ?? []), current.lines]);
      }
    }

    (current ? current.lines : outside).push(line);
  }
  close();

  return {
    items: new Map([...items].map(([id, lines]) => [id, lines.join("\n")])),
    outside: outside.join("\n"),
    duplicates: [...duplicates].sort(),
    nested,
    occurrences: new Map(
      [...all].filter(([, list]) => list.length > 1).map(([id, list]) => [id, list.map((lines) => lines.join("\n"))]),
    ),
  };
}

const COMMENT = /<!--[\s\S]*?-->/g;
const INLINE_CODE = /(`+).*?\1/g;
const STRIKE = /~~(?=\S).+?~~|<(?:del|s|strike)\b[^>]*>/gi;

/**
 * 본문의 취소선(`~~텍스트~~`, `<del>`, `<s>`, `<strike>`)을 찾아 나온 순서대로 돌려준다.
 * 주석, 코드 블록, 인라인 코드 안은 보지 않는다. 화면에 취소선으로 보이지 않기 때문이다.
 * 펜스(`~~~`)와 물결표 하나(`3~5개`)는 취소선이 아니다.
 */
export function findStrikethrough(body: string): string[] {
  const found: string[] = [];
  let fence: string | null = null;
  for (const line of body.replace(/\r\n?/g, "\n").replace(COMMENT, "").split("\n")) {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      if (fence === null) fence = fenceMatch[1] ?? null;
      else if (fence === fenceMatch[1]) fence = null;
      continue;
    }
    if (fence !== null) continue;
    found.push(...(line.replace(INLINE_CODE, "").match(STRIKE) ?? []));
  }
  return found;
}

/** 취소선을 찾았을 때의 안내. 기획서 본문은 지금 기준만 쓴다. */
export function strikethroughProblem(found: string[]): string {
  const shown = found.slice(0, 3).map((text) => `"${text}"`).join(", ");
  const more = found.length > 3 ? ` 외 ${found.length - 3}곳` : "";
  return `본문에 취소선이 있다: ${shown}${more}. 본문에는 지금 기준만 쓰고, 무엇이 바뀌었는지는 개정 기록에 남긴다`;
}
