import type { Goal } from './types.ts';

export const normalizeTag = (raw: string): string => raw.trim().toLowerCase();

export function allUniqueTags(goals: Goal[]): string[] {
  const set = new Set<string>();
  for (const g of goals) {
    for (const t of g.tags ?? []) {
      const n = normalizeTag(t);
      if (n) set.add(n);
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

export function hasTag(g: Goal, tag: string): boolean {
  const target = normalizeTag(tag);
  if (!target) return false;
  return (g.tags ?? []).some((t) => normalizeTag(t) === target);
}

export interface SearchHit {
  goal: Goal;
  matches: string[];
}

export function matchGoal(g: Goal, query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const matches: string[] = [];
  if (g.title.toLowerCase().includes(q)) matches.push('title');
  if ((g.notes ?? '').toLowerCase().includes(q)) matches.push('notes');
  if ((g.tags ?? []).some((t) => t.toLowerCase().includes(q))) matches.push('tags');
  if ((g.logs ?? []).some((l) => (l.note ?? '').toLowerCase().includes(q))) matches.push('logs');
  if ((g.items ?? []).some((it) => it.title.toLowerCase().includes(q))) matches.push('items');
  if ((g.milestones ?? []).some((m) => m.title.toLowerCase().includes(q))) matches.push('milestones');
  if ((g.tasks ?? []).some((t) => t.title.toLowerCase().includes(q))) matches.push('tasks');
  return matches;
}

export function searchGoals(goals: Goal[], query: string, includeArchived = false): SearchHit[] {
  const hits: SearchHit[] = [];
  for (const g of goals) {
    if (!includeArchived && g.archived) continue;
    const matches = matchGoal(g, query);
    if (matches.length) hits.push({ goal: g, matches });
  }
  return hits;
}

export function runTagCommand(
  sub: string | undefined,
  goals: Goal[],
  findGoal: (goals: Goal[], id: string | undefined) => Goal,
  save: (goals: Goal[]) => void,
  fail: (msg: string) => never,
  goalId?: string,
  rawTag?: string,
) {
  if (sub === 'add') {
    const g = findGoal(goals, goalId);
    if (rawTag === undefined) fail('tag required: tag add <goalId> <tag>');
    const tag = normalizeTag(rawTag);
    if (!tag) fail('tag cannot be empty');
    g.tags = g.tags ?? [];
    if (g.tags.some((t) => normalizeTag(t) === tag)) {
      console.log(`Tag "${tag}" already exists on "${g.title}" (${g.id})`);
      return;
    }
    g.tags.push(tag);
    save(goals);
    console.log(`Added tag "${tag}" to "${g.title}" (${g.id})`);
    return;
  }
  if (sub === 'remove') {
    const g = findGoal(goals, goalId);
    if (rawTag === undefined) fail('tag required: tag remove <goalId> <tag>');
    const tag = normalizeTag(rawTag);
    if (!tag) fail('tag cannot be empty');
    const tags = g.tags ?? [];
    const next = tags.filter((t) => normalizeTag(t) !== tag);
    if (next.length === tags.length) {
      console.log(`Tag "${tag}" not present on "${g.title}" (${g.id})`);
      return;
    }
    if (next.length) g.tags = next;
    else delete g.tags;
    save(goals);
    console.log(`Removed tag "${tag}" from "${g.title}" (${g.id})`);
    return;
  }
  if (sub === 'list') {
    if (goalId) {
      const g = findGoal(goals, goalId);
      const tags = (g.tags ?? []).map(normalizeTag).filter(Boolean);
      if (!tags.length) console.log(`No tags on "${g.title}" (${g.id}).`);
      else console.log(`${g.title} (${g.id}): ${tags.join(', ')}`);
      return;
    }
    const counts = new Map<string, number>();
    for (const g of goals) {
      for (const t of new Set((g.tags ?? []).map(normalizeTag).filter(Boolean))) {
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    if (!counts.size) {
      console.log('No tags found.');
      return;
    }
    for (const [t, n] of [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      console.log(`${t} (${n})`);
    }
    return;
  }
  fail('tag subcommand must be "add", "remove", or "list"');
}
