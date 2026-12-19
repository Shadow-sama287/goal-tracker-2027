export type Area = 'career' | 'health' | 'learning' | 'projects' | 'custom';
export const AREAS: Area[] = ['career', 'health', 'learning', 'projects', 'custom'];
export type Status = 'active' | 'done' | 'dropped';
export const STATUSES: Status[] = ['active', 'done', 'dropped'];

export interface Milestone { id: string; title: string; quarter: string; done: boolean }
export interface Task { id: string; title: string; week: string; done: boolean }
export interface ProgressLog { date: string; value: number; note: string }
export interface Goal {
  id: string;
  title: string;
  area: Area;
  target: number;
  unit: string;
  deadline: string;
  status: Status;
  milestones: Milestone[];
  tasks: Task[];
  logs: ProgressLog[];
}
