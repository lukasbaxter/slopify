import { z } from 'zod';
import { Timestamp } from './common.ts';
import { route } from './route.ts';

const Time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'A time like 04:00');

/** When a task runs by itself. Times are the server's local time. */
export const Schedule = z
  .discriminatedUnion('mode', [
    z.object({ mode: z.literal('off') }),
    z.object({ mode: z.literal('interval'), hours: z.number().min(0.25).max(720) }),
    z.object({ mode: z.literal('daily'), at: Time }),
    z.object({ mode: z.literal('weekly'), day: z.number().int().min(0).max(6).describe('0 is Sunday'), at: Time }),
    z.object({ mode: z.literal('watch') }).describe('When files change. Only for tasks that watch a folder.'),
  ])
  .meta({ id: 'Schedule' });
export type Schedule = z.infer<typeof Schedule>;

const SettingBase = { key: z.string(), label: z.string(), help: z.string().optional() };
/** A knob of a task, with what it is set to now. */
export const TaskSetting = z
  .discriminatedUnion('type', [
    z.object({ ...SettingBase, type: z.literal('select'), options: z.array(z.object({ value: z.string(), label: z.string() })), default: z.string(), value: z.string() }),
    z.object({ ...SettingBase, type: z.literal('number'), min: z.number(), max: z.number(), unit: z.string().optional(), default: z.number(), value: z.number() }),
    z.object({ ...SettingBase, type: z.literal('toggle'), default: z.boolean(), value: z.boolean() }),
    z.object({ ...SettingBase, type: z.literal('text'), placeholder: z.string().optional(), maxLength: z.number().int().optional(), default: z.string(), value: z.string() }),
  ])
  .meta({ id: 'TaskSetting' });

export const Task = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    schedule: Schedule,
    canWatch: z.boolean(),
    nextRunAt: Timestamp.nullable().describe('Null when it does not run by the clock'),
    settings: z.array(TaskSetting),
    running: z.object({ startedAt: Timestamp, step: z.string(), progress: z.number().min(0).max(1).nullable() }).nullable(),
    lastRun: z
      .object({ startedAt: Timestamp, endedAt: Timestamp, ok: z.boolean(), summary: z.string().describe('What it did, or why it failed') })
      .nullable(),
    info: z.string().nullable().describe('A line about the state of its work, shown while it is not running'),
  })
  .meta({ id: 'Task' });

const TaskParams = z.object({ id: z.string() });

export const taskRoutes = {
  tasks: route({
    id: 'listTasks',
    method: 'GET',
    path: '/tasks',
    access: 'admin',
    summary: 'Every recurring chore: its schedule, whether it is running, how it last went',
    response: z.array(Task),
  }),
  runTask: route({
    id: 'runTask',
    method: 'POST',
    path: '/tasks/:id/run',
    access: 'admin',
    summary: 'Start a task now',
    params: TaskParams,
    response: Task,
  }),
  setTaskSchedule: route({
    id: 'setTaskSchedule',
    method: 'PUT',
    path: '/tasks/:id/schedule',
    access: 'admin',
    summary: 'Change when a task runs',
    params: TaskParams,
    body: z.object({ schedule: Schedule }),
    response: Task,
  }),
  setTaskSettings: route({
    id: 'setTaskSettings',
    method: 'PUT',
    path: '/tasks/:id/settings',
    access: 'admin',
    summary: 'Change settings of a task. Only the keys given change.',
    params: TaskParams,
    body: z.object({ values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])) }),
    response: Task,
  }),
};
