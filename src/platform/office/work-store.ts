// The recorded work the office shows: published records everywhere, the Lab's own in the Lab
// ─────────────────────────────────────────────────────────────────────────────
// Reads files and starts nothing. A published record (./work/<task>.json) came in
// with a reviewed change and is part of the build. In the Lab the recorder's own
// folder is read as well (lab/office/work-cli.ts), so the Owner sees a task while
// an agent works on it, and a confidential one at all.
//
// Every record is verified on every read (work.ts verifyWork). One that is not
// whole, or claims a success it did not earn, is named with what is wrong with it
// and nothing of its content is shown.

import * as fs from 'fs';
import * as path from 'path';
import { isLab } from '../environment';
import { summariseWork, type WorkRecord, type WorkSummary } from './work';

const PUBLISHED_DIR = path.join(__dirname, 'work');
/** More than a pilot needs, and a bound on what one read of the office may cost. */
export const WORK_LIMIT = 100;
const MAX_BYTES = 1024 * 1024;

export type WorkSource = 'PUBLISHED' | 'LAB';
export interface RecordedWork {
  records: Array<WorkSummary & { source: WorkSource }>;
  /** Files that hold no record this office may show, each with why. */
  invalid: Array<{ file: string; source: WorkSource; issues: string[] }>;
  /** Whether the Lab's own folder was read too. */
  live: boolean;
}

const labDir = (): string => process.env.FAMILISTA_OFFICE_WORK_DIR || path.join(process.cwd(), 'lab', 'office', '.work');

interface RecordFile { name: string; file: string; source: WorkSource }
function filesOf(source: WorkSource, dir: string): RecordFile[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).sort().flatMap((n): RecordFile[] => {
    if (source === 'PUBLISHED') return n.endsWith('.json') ? [{ name: n.slice(0, -5).toUpperCase(), file: path.join(dir, n), source }] : [];
    const file = path.join(dir, n, 'record.json');
    return fs.existsSync(file) ? [{ name: n, file, source }] : [];
  });
}

function readOne(f: RecordFile): WorkSummary | string[] {
  if (fs.statSync(f.file).size > MAX_BYTES) return ['TOO_LARGE'];
  try {
    const s = summariseWork(JSON.parse(fs.readFileSync(f.file, 'utf8')) as WorkRecord);
    // A record stands under its own task's name, or it could stand in for another's.
    const issues = s.taskId === f.name ? s.issues : [...s.issues, 'FILE_NAME'];
    return issues.length ? issues : s;
  } catch { return ['UNREADABLE']; }
}

/** Newest first. A task both published and still in the Lab's folder is shown once, as published. */
export function readRecordedWork(dirs: { published?: string; lab?: string } = {}): RecordedWork {
  const live = isLab();
  const files = [...filesOf('PUBLISHED', dirs.published ?? PUBLISHED_DIR), ...(live ? filesOf('LAB', dirs.lab ?? labDir()) : [])];
  const out: RecordedWork = { records: [], invalid: [], live };
  for (const f of files.slice(0, WORK_LIMIT)) {
    const r = readOne(f);
    if (Array.isArray(r)) out.invalid.push({ file: f.name, source: f.source, issues: r });
    else if (!out.records.some((x) => x.taskId === r.taskId)) out.records.push({ ...r, source: f.source });
  }
  out.records.sort((a, b) => b.assignedAt.localeCompare(a.assignedAt) || a.taskId.localeCompare(b.taskId));
  return out;
}
