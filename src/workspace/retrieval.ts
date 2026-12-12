import { MAX_CLIPS, type Clip, type Reference } from './references.ts';
import { gapSeparator } from '../document/model.ts';

// Compute in the browser, on preview/send only. A request never needs a copy
// of the index, another project's data or a list of unrelated paper titles.
const normalize = (s: string) => s.normalize('NFKC').toLowerCase();
const generic = new Set(
  (
    'please about discuss compare from into what where which how this that with between these using does ' +
    'are can the and for its any has our have show paper papers references research source sources evidence study studies ' +
    '参考 文献 研究 支持 证据 修改 改写 观点 对比 分析 依据 结果 这个 原文 选文 这段 是否 讨论 文章 什么 怎么 说明 方法 数据 结论 论文 资料 相关 以上'
  ).split(' '),
);
function terms(value: string) {
  const result = new Set<string>();
  const words =
    normalize(value.replace(gapSeparator, ' ')).match(
      /[\p{Script=Han}]+|(?:(?!\p{Script=Han})[\p{L}\p{N}]){2,}/gu,
    ) ?? [];
  for (const word of words) {
    if (result.size >= 28) break;
    if (generic.has(word) || /^\d+$/u.test(word)) continue;
    if (!/\p{Script=Han}/u.test(word)) {
      result.add(word);
      continue;
    }
    // Overlapping bigrams also match terms in continuous Chinese prose.
    const chars = [...word];
    for (let i = 1; i < chars.length && result.size < 28; i++) {
      const pair = chars[i - 1] + chars[i];
      if (!generic.has(pair)) result.add(pair);
    }
  }
  return Array.from(result);
}
function count(text: string, keys: string[]) {
  let score = 0;
  for (const key of keys) {
    // Do not match short acronyms such as AI inside longer Latin words.
    if (!text.includes(key)) continue;
    if (/^[a-z0-9]+$/u.test(key) && !new RegExp('\\b' + key + '\\b').test(text)) continue;
    score += /\p{Script=Han}/u.test(key) ? 1 : 2;
  }
  return score;
}

export function retrieve(library: Reference[], question: string, selection = ''): Clip[] {
  if (!library.length || !question.trim()) return [];
  const asksForEvidence =
    /文献|引用|依据|资料|证据|研究|出处|支持|论据|参考|检索|来源|印证|references?|cita(?:tion|tions)|cite|sources?|studies|papers?|evidence|support/iu.test(
      question,
    );
  // Pure polish and follow-up requests do not implicitly resend evidence.
  if (
    !asksForEvidence &&
    /润色|精简|改写|修改|续写|扩写|调整|刚才|上轮|polish|rewrite|rephrase|shorten/iu.test(question)
  )
    return [];
  const query = terms(question);
  const selected = terms(selection);
  const ranked: (Clip & { score: number })[] = [];
  const overview =
    /综述|有哪些文献|概括|总结|梳理|summari[sz]e|overview/iu.test(question) && asksForEvidence;
  for (const source of library) {
    const name = normalize(source.title.replace(/\.[a-z0-9]+$/i, ''));
    const byName = count(name, query);
    for (let index = 0; index < source.parts.length; index++) {
      const part = source.parts[index];
      const text = normalize(part.location + '\n' + part.text);
      const direct = count(text, query);
      const context = selected.length ? count(text, selected) : 0;
      if (
        !direct &&
        !(byName && !index) &&
        !(context >= 2 || (asksForEvidence && context)) &&
        !(overview && !index)
      )
        continue;
      const score = direct * 4 + byName * 2 + Math.min(8, context) + (overview && !index ? 1 : 0);
      ranked.push({ source, part, score });
    }
  }
  ranked.sort((a, b) => b.score - a.score);
  const result: Clip[] = [];
  for (const { source, part, score } of ranked) {
    if (score < ranked[0].score / 4) break;
    if (result.some((c) => c.part.text === part.text || (overview && c.source === source))) continue;
    result.push({ source, part });
    if (result.length === MAX_CLIPS) break;
  }
  return result;
}
