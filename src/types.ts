export type Area = 'career' | 'health' | 'learning' | 'projects' | 'custom';
export const AREAS: Area[] = ['career', 'health', 'learning', 'projects', 'custom'];
export type Status = 'active' | 'done' | 'dropped';
export const STATUSES: Status[] = ['active', 'done', 'dropped'];
export type Repeat = 'daily' | 'weekly' | 'monthly';
export const REPEATS: Repeat[] = ['daily', 'weekly', 'monthly'];

export interface Milestone { id: string; title: string; quarter: string; done: boolean }
export interface Task { id: string; title: string; week: string; done: boolean }
export interface ProgressLog { date: string; value: number; note: string }
export interface ChecklistItem { id: string; title: string; done: boolean; doneDate?: string }
export interface Goal {
  id: string;
  title: string;
  area: Area;
  kind?: 'numeric' | 'checklist';
  target: number;
  unit: string;
  deadline: string;
  status: Status;
  milestones: Milestone[];
  tasks: Task[];
  items?: ChecklistItem[];
  logs: ProgressLog[];
  tags?: string[];
  notes?: string;
  archived?: boolean;
  repeat?: Repeat;
}

export interface JournalEntry {
  id: string;
  date: string;
  text: string;
}

export interface StoreData {
  goals: Goal[];
  journal: JournalEntry[];
}
