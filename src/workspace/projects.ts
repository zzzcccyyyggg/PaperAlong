import { unzipSync } from 'fflate';
import { checkSession } from './identity.ts';
import { openSession, saveSession, type Session } from './session.ts';
import type { Target } from '../document/model.ts';
import { currentPassage } from '../document/passage.ts';
import type { Site } from '../ui/Site';

export type User = { username: string; displayName?: string; used: number; quota: number };
export type Account = {
  enabled: boolean;
  user: User | null;
  registration: boolean;
  site?: Site;
  version?: string;
  model?: string | null;
};
export type ProjectSummary = {
  format: 'docx' | 'tex';
  words: number;
  drafts: number;
  notes: number;
  references: number;
  pending: number;
};
export type Version = { revision: number; updated: number; size: number; summary?: ProjectSummary };
export type Project = Version & { id: string; name: string };
export type Binding = { project: Project; owner: string; bytes: Uint8Array };
type Result = { project: Project; user: User };

// Keep project listings independent of the paper's size. The summary never
// includes an excerpt, a filename, a question, or any bibliographic details.
export function projectSummary({
  book,
  notes,
  discussions,
  drafts,
  composition,
}: Session): ProjectSummary {
  const live = (target: Target) =>
    !target.block.readonly &&
    (target.passage
      ? currentPassage(book.blocks, target.passage)
      : book.get(target.block.id) === target.block);
  return {
    format: book.file.format,
    words: book.blocks.reduce((n, b) => n + b.text.replace(/\s/gu, '').length, 0),
    drafts: (drafts?.items.filter((d) => live(d.target)).length ?? 0) + Number(!!composition),
    notes: notes.length,
    references: discussions.library.length,
    pending: discussions.records.filter(
      ({ target, data }) => target && live(target) && !data.isExample && data.proposal.trim(),
    ).length,
  };
}

export class CloudError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request(
  path: string,
  owner?: string,
  method = 'GET',
  payload?: unknown,
  extra?: Record<string, string>,
) {
  const binary = payload instanceof Uint8Array;
  let res: Response;
  try {
    res = await fetch('/api/' + path, {
      method,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(90000),
      headers: {
        ...(owner ? { 'X-PaperAlong-User': encodeURIComponent(owner) } : {}),
        ...(method === 'GET'
          ? {}
          : {
              'X-PaperAlong': '1',
              'Content-Type': binary ? 'application/octet-stream' : 'application/json',
            }),
        ...extra,
      },
      body: binary ? Uint8Array.from(payload) : JSON.stringify(payload),
    });
  } catch {
    throw new CloudError('连接失败，请检查网络后重试。', 0);
  }
  checkSession(res, owner);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new CloudError(data.error || '无法访问项目服务，请重试。', res.status);
  }
  return res;
}

export async function account(): Promise<Account> {
  return (await request('account')).json();
}
export async function signIn(username: string, password: string, invite?: string): Promise<Account> {
  const path = invite === undefined ? 'login' : 'register';
  return (await request(path, undefined, 'POST', { username, password, invite })).json();
}
export async function signOut(owner: string) {
  await request('logout', owner, 'POST', {});
}
export async function listProjects(owner: string): Promise<{ projects: Project[]; user: User }> {
  return (await request('projects', owner)).json();
}
const url = (p: Project) => 'projects/' + encodeURIComponent(p.id);
export async function listVersions(owner: string, project: Project): Promise<Version[]> {
  return (await (await request(url(project) + '/versions', owner)).json()).versions;
}
export async function getProject(owner: string, project: Project, version?: Version) {
  const res = await request(url(project) + (version ? '/versions/' + version.revision : ''), owner);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const session = await openSession('project.paperalong', bytes);
  const revision = Number(res.headers.get('x-project-revision'));
  if (!version && revision !== project.revision)
    throw new CloudError('项目刚刚发生更新，请刷新列表后再打开。', 409);
  return { session, binding: { owner, project, bytes } };
}
export async function createProject(owner: string, name: string, session: Session) {
  const bytes = saveSession(session);
  const clean = await openSession('project.paperalong', bytes);
  const { project, user }: Result = await (
    await request('projects', owner, 'POST', bytes, {
      'X-Project-Name': encodeURIComponent(name),
      'X-Project-Summary': JSON.stringify(projectSummary(clean)),
    })
  ).json();
  return { session: clean, binding: { owner, project, bytes }, user };
}
export async function renameProject(owner: string, project: Project, name: string): Promise<Result> {
  return (await request(url(project), owner, 'PATCH', { name, revision: project.revision })).json();
}
export async function deleteProject(owner: string, project: Project) {
  await request(url(project), owner, 'DELETE', { revision: project.revision });
}

// saveSession stores the original file verbatim. Skip sending that byte range
// only if it matches the exact previous revision already held by this project.
function source(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  for (let i = 0; i < 2; i++) {
    if (
      pos + 30 > bytes.length ||
      view.getUint32(pos, true) !== 0x04034b50 ||
      view.getUint16(pos + 8, true) !== 0
    )
      return;
    const length = view.getUint32(pos + 18, true);
    const nameEnd = pos + 30 + view.getUint16(pos + 26, true);
    const start = nameEnd + view.getUint16(pos + 28, true);
    if (start + length > bytes.length) return;
    const name = new TextDecoder().decode(bytes.subarray(pos + 30, nameEnd));
    if (/^source\.(docx|tex)$/.test(name)) return { start, length };
    pos = start + length;
  }
}
function sharedSource(previous: Uint8Array, next: Uint8Array, minimum: number) {
  const a = source(previous),
    b = source(next);
  if (!a || !b || a.length !== b.length || b.length < minimum) return;
  for (let i = 0; i < a.length; i++) if (previous[a.start + i] !== next[b.start + i]) return;
  return { a, b };
}

// Compare two validated workspaces. ZIP timestamps can differ and selecting
// several lines can by itself require a v4 anchor. Every other manifest
// field (including the entire chat and drafts) and the source must match.
export function sameWorkspaceContent(previous: Uint8Array, next: Uint8Array) {
  if (!sharedSource(previous, next, 1)) return false;
  function content(bytes: Uint8Array) {
    const files = unzipSync(bytes, {
      filter: (f) => f.name === 'workspace.json' && f.compression === 0,
    });
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files['workspace.json']));
    if (![2, 3, 4].includes(data.version)) return;
    delete data.version;
    delete data.place;
    delete data.selection;
    return JSON.stringify(data);
  }
  const saved = content(previous);
  return saved !== undefined && saved === content(next);
}

export function compact(previous: Uint8Array, next: Uint8Array): { body: Uint8Array; copy?: string } {
  const shared = sharedSource(previous, next, 4096);
  if (!shared) return { body: next };
  const { a, b } = shared;
  const body = new Uint8Array(next.length - b.length);
  body.set(next.subarray(0, b.start));
  body.set(next.subarray(b.start + b.length), b.start);
  return { body, copy: [a.start, b.length, b.start].join(',') };
}
export async function updateProject(
  binding: Binding,
  bytes: Uint8Array,
  checkpoint: boolean,
  summary?: ProjectSummary,
): Promise<Result> {
  const { project, owner } = binding;
  const { body, copy } = compact(binding.bytes, bytes);
  return (
    await request(url(project), owner, 'PUT', body, {
      'X-Project-Revision': String(project.revision),
      ...(summary ? { 'X-Project-Summary': JSON.stringify(summary) } : {}),
      ...(checkpoint ? { 'X-Checkpoint': '1' } : {}),
      ...(copy ? { 'X-Copy-Source': copy } : {}),
    })
  ).json();
}
