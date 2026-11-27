import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { api, AiwError, onEvent, toast, useAction, useProjectId, useResource, useStore, ui } from '../lib/api';
import { navigate, useRoute } from '../lib/router';
import { bytes, fmtDateTime, ko } from '../lib/format';
import { Badge, Button, Card, Confirm, Empty, ErrorState, Field, Kpi, Load, Modal, PageHead, Seg, Skeleton, State, Tabs, VirtualList } from '../ui/kit';
import { BarChart, BoxPlot, Donut, Histogram } from '../ui/charts';
import type { TermChunk } from './xterm';

const Editor = lazy(() => import('./monaco'));
const DiffEditor = lazy(() => import('./monaco').then((m) => ({ default: m.DiffEditor })));
const CrdtEditor = lazy(() => import('./monaco').then((m) => ({ default: m.CrdtEditor })));
const XTerm = lazy(() => import('./xterm'));

interface FileV { id: string; path: string; version: number; sha256: string | null; size: number; is_text: boolean; language: string; editable: boolean; updated_by: string; updated_at: string; content?: string | null }
interface Ws { id: string; title: string; task_id: string | null; branch: string | null; file_count: number; bytes: number }
interface Open { path: string; language: string; original: string; value: string; version: number | null; sha: string | null; state: 'clean' | 'dirty' | 'saving' | 'conflict' | 'error'; error?: string; binary?: boolean }

function buildTree(files: FileV[]) {
  const root: Record<string, any> = {};
  for (const f of files) { let n = root; const parts = f.path.split('/'); parts.forEach((p, i) => { if (i === parts.length - 1) n[p] = f; else n = n[p] ??= {}; }); }
  return root;
}
function Tree({ node, depth, open, onOpen, prefix = '' }: { node: Record<string, any>; depth: number; open: string | null; onOpen: (p: string) => void; prefix?: string }) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const keys = Object.keys(node).sort((a, b) => Number('path' in node[a]) - Number('path' in node[b]) || a.localeCompare(b));
  return <>{keys.map((k) => { const v = node[k]; const isFile = typeof v.path === 'string' && typeof v.version === 'number'; const full = prefix + k; return isFile ? <button key={full} className="node" style={{ paddingLeft: 10 + depth * 14 }} aria-selected={open === v.path} onClick={() => onOpen(v.path)} title={`${v.path} · v${v.version} · ${bytes(v.size)}`}>📄 {k}</button> : <div key={full}><button className="node" style={{ paddingLeft: 10 + depth * 14 }} onClick={() => setCollapsed((c) => ({ ...c, [full]: !c[full] }))} aria-expanded={!collapsed[full]}>{collapsed[full] ? '▸' : '▾'} 📁 {k}</button>{!collapsed[full] && <Tree node={v} depth={depth + 1} open={open} onOpen={onOpen} prefix={full + '/'} />}</div>; })}</>;
}

export function IDE() {
  const pid = useProjectId();
  const route = useRoute();
  const online = useStore(ui, (s) => s.online);
  const wss = useResource<Ws[]>(pid ? `workspaces:${pid}` : null, () => api.get(`/v1/projects/${pid}/workspaces`), 30_000);
  const wsId = route.query.ws ?? wss.data?.[0]?.id ?? null;
  const files = useResource<FileV[]>(wsId ? `files:${wsId}` : null, async () => { const out: FileV[] = []; for await (const f of api.paginate<FileV>(`/v1/workspaces/${wsId}/files`, { limit: 1000 })) out.push(f); return out; }, 15_000);
  const [tabs, setTabs] = useState<Open[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [mode, setMode] = useState<'edit' | 'diff' | 'history'>('edit');
  const [panel, setPanel] = useState<'search' | 'docs' | 'conflicts'>('search');
  const [newFile, setNewFile] = useState(false);
  const [treeOpen, setTreeOpen] = useState(false);
  const cur = tabs.find((t) => t.path === active) ?? null;
  const tree = useMemo(() => buildTree(files.data ?? []), [files.data]);
  const openFile = useCallback(async (path: string) => {
    setActive(path); setTreeOpen(false);
    if (tabs.some((t) => t.path === path)) return;
    try {
      const f = await api.get<FileV>(`/v1/workspaces/${wsId}/files`, { path });
      setTabs((ts) => [...ts, { path, language: f.language, original: f.content ?? '', value: f.content ?? '', version: f.version, sha: f.sha256, state: 'clean', binary: f.content === null || f.content === undefined }]);
    } catch (e) { toast((e as Error).message, 'bad'); }
  }, [tabs, wsId]);
  // remote saves by other principals: mark open tabs stale (never silently overwrite)
  useEffect(() => onEvent((e) => {
    if (e.type !== 'file.saved') return;
    const p = e.payload as { workspace_id: string; path: string; version: number };
    if (p.workspace_id !== wsId) return;
    setTabs((ts) => ts.map((t) => (t.path === p.path && t.version !== null && p.version > t.version ? (t.state === 'dirty' ? { ...t, state: 'conflict', error: `다른 주체가 v${p.version}을 저장했습니다` } : { ...t, error: `원격 v${p.version} 있음 — 새로고침하세요` }) : t)));
  }), [wsId]);
  const save = async (t: Open, force = false) => {
    setTabs((ts) => ts.map((x) => (x.path === t.path ? { ...x, state: 'saving' } : x)));
    try {
      let expected = t.version;
      if (force) { const latest = await api.get<FileV>(`/v1/workspaces/${wsId}/files`, { path: t.path }); expected = latest.version; }
      const r = await api.put<{ file: FileV; conflict?: { conflict_path: string } }>(`/v1/workspaces/${wsId}/files`, { path: t.path, content: t.value, expected_version: expected });
      setTabs((ts) => ts.map((x) => (x.path === t.path ? { ...x, state: 'clean', version: r.file.version, sha: r.file.sha256, original: t.value, error: undefined } : x)));
      toast(`저장됨 v${r.file.version} · ${r.file.sha256?.slice(0, 10)}…`, 'ok');
      files.reload();
    } catch (e) {
      const err = e as AiwError;
      setTabs((ts) => ts.map((x) => (x.path === t.path ? { ...x, state: err.code === 'VERSION_CONFLICT' ? 'conflict' : 'error', error: err.message } : x)));
    }
  };
  if (!pid) return <Empty title="프로젝트를 선택하세요" />;
  return (
    <div className={`ide ${treeOpen ? 'tree-open' : ''}`} style={{ height: '100%' }}>
      <aside className="ide-tree" aria-label="파일 탐색기">
        <div className="stack" style={{ padding: 10, gap: 8, borderBottom: '1px solid var(--border)' }}>
          <select className="select" value={wsId ?? ''} onChange={(e) => navigate('/ide', { ws: e.target.value })} aria-label="작업 공간">{wss.data?.map((w) => <option key={w.id} value={w.id}>{w.title}{w.branch ? ` (${w.branch})` : ''}</option>)}</select>
          <div className="row"><Button size="sm" onClick={() => setNewFile(true)}>＋ 파일</Button><label className="btn sm" style={{ cursor: 'pointer' }}>업로드<input type="file" hidden multiple onChange={async (e) => { for (const f of [...(e.target.files ?? [])]) { const b = new Uint8Array(await f.arrayBuffer()); let s = ''; for (const x of b) s += String.fromCharCode(x); try { await api.put(`/v1/workspaces/${wsId}/files`, { path: f.name, content_base64: btoa(s), expected_version: null }); toast(`${f.name} 업로드`, 'ok'); } catch (er) { toast((er as Error).message, 'bad'); } } files.reload(); }} /></label></div>
        </div>
        <Load r={files} empty={(d) => (!d.length ? <div className="faint" style={{ padding: 12 }}>파일 없음 — 새 파일을 만들거나 업로드하세요.</div> : null)}>{() => <div style={{ padding: '6px 0' }}><Tree node={tree} depth={0} open={active} onOpen={(p) => void openFile(p)} /></div>}</Load>
      </aside>
      <section className="ide-main">
        <div className="ide-tabs" role="tablist" aria-label="열린 파일">
          <Button kind="ghost" size="sm" onClick={() => setTreeOpen((v) => !v)} aria-label="파일 트리" className="show-mobile-only">☰</Button>
          {tabs.map((t) => <button key={t.path} role="tab" className="ide-tab" aria-selected={t.path === active} onClick={() => setActive(t.path)}>{t.state === 'dirty' ? '● ' : t.state === 'conflict' ? '⚠ ' : ''}{t.path.split('/').pop()}<span onClick={(e) => { e.stopPropagation(); if (t.state === 'dirty' && !confirm('저장하지 않은 변경이 있습니다. 닫을까요?')) return; setTabs((ts) => ts.filter((x) => x.path !== t.path)); if (active === t.path) setActive(null); }} aria-label="닫기" style={{ marginLeft: 6, opacity: 0.6 }}>✕</span></button>)}
          <div style={{ flex: 1 }} />
          {cur && <Seg label="편집기 모드" value={mode} onChange={setMode} items={[['edit', '편집'], ['diff', 'Diff'], ['history', '이력']]} />}
        </div>
        <div className="ide-editor">
          {!cur ? <Empty title="파일을 여세요">왼쪽 탐색기에서 파일을 선택하면 Monaco 편집기로 열립니다. 저장은 Ctrl+S, 버전 충돌은 덮어쓰지 않고 알려드립니다.</Empty>
            : cur.binary ? <Empty title="바이너리/대형 파일">텍스트 편집기로 열지 않습니다. 결과물 화면에서 다운로드하세요.</Empty>
            : <Suspense fallback={<div style={{ padding: 20 }}><Skeleton lines={8} /></div>}>
              {mode === 'edit' && <Editor path={cur.path} value={cur.value} language={cur.language} onChange={(v) => setTabs((ts) => ts.map((x) => (x.path === cur.path ? { ...x, value: v, state: v === x.original ? 'clean' : x.state === 'conflict' ? 'conflict' : 'dirty' } : x)))} onSave={() => void save(cur)} />}
              {mode === 'diff' && <DiffEditor original={cur.original} modified={cur.value} language={cur.language} />}
              {mode === 'history' && <FileHistory wsId={wsId!} path={cur.path} />}
            </Suspense>}
        </div>
        {cur && <div className="ide-status" role="status">
          <span>{cur.path}</span><span>v{cur.version ?? '—'}</span><span className="mono">{cur.sha?.slice(0, 12) ?? ''}</span><span>{cur.language}</span>
          <Badge tone={cur.state === 'clean' ? 'ok' : cur.state === 'dirty' ? 'warn' : cur.state === 'saving' ? 'info' : 'bad'}>{{ clean: '서버와 일치', dirty: '로컬 변경(미저장)', saving: '저장 중', conflict: '버전 충돌', error: '저장 실패' }[cur.state]}</Badge>
          {!online && <Badge tone="bad">오프라인</Badge>}
          {cur.error && <span style={{ color: 'var(--danger)' }}>{cur.error}</span>}
          <div style={{ flex: 1 }} />
          {cur.state === 'conflict' && <><Button size="sm" onClick={() => void openFileFresh()}>서버 버전 불러오기</Button><Button size="sm" kind="danger-ghost" onClick={() => void save(cur, true)}>최신 버전 위에 저장</Button></>}
          <Button size="sm" kind="primary" disabled={cur.state !== 'dirty' && cur.state !== 'error'} onClick={() => void save(cur)}>저장 (Ctrl+S)</Button>
        </div>}
        <div className="ide-bottom">
          <Tabs value={panel} onChange={setPanel} items={[['search', '검색'], ['docs', '공동 편집 문서'], ['conflicts', '충돌']]} />
          <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 10 }}>
            {panel === 'search' && wsId && <SearchPanel wsId={wsId} onOpen={(p) => void openFile(p)} />}
            {panel === 'docs' && <DocsPanel projectId={pid} />}
            {panel === 'conflicts' && wsId && <ConflictPanel wsId={wsId} />}
          </div>
        </div>
      </section>
      {newFile && wsId && <NewFile wsId={wsId} onClose={() => setNewFile(false)} onCreated={(p) => { files.reload(); void openFile(p); }} />}
    </div>
  );
  async function openFileFresh() {
    if (!cur) return;
    const f = await api.get<FileV>(`/v1/workspaces/${wsId}/files`, { path: cur.path });
    setTabs((ts) => ts.map((x) => (x.path === cur.path ? { ...x, original: f.content ?? '', value: f.content ?? '', version: f.version, sha: f.sha256, state: 'clean', error: undefined } : x)));
  }
}

function FileHistory({ wsId, path }: { wsId: string; path: string }) {
  const h = useResource<{ version: number; sha256: string; size: number; actor_id: string; op: string; created_at: string }[]>(`files:${wsId}:hist:${path}`, () => api.get(`/v1/workspaces/${wsId}/history`, { path }), 10_000);
  const [sel, setSel] = useState<number | null>(null);
  const diff = useResource<{ hunks: { op: string; line: string; a?: number; b?: number }[]; added: number; removed: number; truncated: boolean }>(sel ? `files:${wsId}:diff:${path}:${sel}` : null, () => api.get(`/v1/workspaces/${wsId}/diff`, { path, from: sel! - 1, to: sel! }), 60_000);
  const restore = useAction((v: number) => api.post(`/v1/workspaces/${wsId}/files/restore`, { path, version: v }), { invalidate: [`files:${wsId}`], onSuccess: () => toast('복원했습니다 (새 버전으로 기록)', 'ok') });
  return (
    <div style={{ position: 'absolute', inset: 0, display: 'grid', gridTemplateColumns: '280px 1fr', overflow: 'hidden' }}>
      <div style={{ overflow: 'auto', borderRight: '1px solid var(--border)' }}><Load r={h}>{(d) => <div className="list">{d.map((v) => <button key={v.version} className="list-item" aria-selected={sel === v.version} onClick={() => setSel(v.version)}><div className="stack" style={{ gap: 0 }}><b>v{v.version} · {v.op}</b><span className="faint">{fmtDateTime(v.created_at)} · {bytes(v.size)}</span></div></button>)}</div>}</Load></div>
      <div style={{ overflow: 'auto' }}>{sel ? <Load r={diff}>{(d) => <div className="diff"><div className="row" style={{ padding: 8, gap: 8 }}><Badge tone="ok">+{d.added}</Badge><Badge tone="bad">−{d.removed}</Badge><Button size="sm" pending={restore.pending} onClick={() => void restore.run(sel)}>이 버전으로 복원</Button></div>{d.truncated ? <div className="faint" style={{ padding: 10 }}>파일이 커서 줄 단위 비교를 생략했습니다.</div> : d.hunks.map((x, i) => <div key={i} className={x.op === '+' ? 'add' : x.op === '-' ? 'del' : ''}><span className="ln">{x.a ?? ''}</span><span className="ln">{x.b ?? ''}</span>{x.op} {x.line}</div>)}</div>}</Load> : <Empty title="버전을 선택하세요" />}</div>
    </div>
  );
}
function SearchPanel({ wsId, onOpen }: { wsId: string; onOpen: (p: string) => void }) {
  const [q, setQ] = useState('');
  const [go, setGo] = useState('');
  const r = useResource<{ file_matches: string[]; matches: { path: string; line: number; text: string }[]; truncated: boolean }>(go ? `files:${wsId}:search:${go}` : null, () => api.get(`/v1/workspaces/${wsId}/search`, { q: go }), 10_000);
  return <div className="stack"><form className="row" onSubmit={(e) => { e.preventDefault(); setGo(q); }}><input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="전체 검색 (내용·파일명)" aria-label="전체 검색" /><Button type="submit">검색</Button></form>{r.data && <div className="list mono" style={{ fontSize: 12.5 }}>{r.data.file_matches.map((p) => <button key={p} className="list-item" onClick={() => onOpen(p)}>📄 {p}</button>)}{r.data.matches.map((m, i) => <button key={i} className="list-item" onClick={() => onOpen(m.path)}><span className="faint">{m.path}:{m.line}</span> <span className="ellipsis">{m.text}</span></button>)}{!r.data.matches.length && !r.data.file_matches.length && <span className="faint">결과 없음</span>}</div>}</div>;
}
function ConflictPanel({ wsId }: { wsId: string }) {
  const r = useResource<{ id: string; path: string; conflict_path: string; left_version: number; created_at: string }[]>(`files:${wsId}:conflicts`, () => api.get(`/v1/workspaces/${wsId}/conflicts`), 15_000);
  const resolve = useAction((id: string) => api.post(`/v1/workspaces/${wsId}/conflicts/resolve`, { conflict_id: id, resolution: 'resolved' }), { invalidate: [`files:${wsId}:conflicts`] });
  return <Load r={r} empty={(d) => (!d.length ? <span className="faint">열린 충돌 없음</span> : null)}>{(d) => <div className="list">{d.map((c) => <div key={c.id} className="row between"><span>⚠ <code>{c.path}</code> v{c.left_version} ↔ 보존된 사본 <code>{c.conflict_path}</code></span><Button size="sm" onClick={() => void resolve.run(c.id)}>해결 표시</Button></div>)}</div>}</Load>;
}
function DocsPanel({ projectId }: { projectId: string }) {
  const r = useResource<{ id: string; title: string; last_seq: number; updated_at: string }[]>(`docs:${projectId}`, () => api.get(`/v1/projects/${projectId}/documents`), 15_000);
  const [open, setOpen] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [title, setTitle] = useState('');
  const create = useAction(() => api.post<{ id: string }>('/v1/documents', { project_id: projectId, title }), { invalidate: [`docs:${projectId}`], onSuccess: (d) => { setOpen(d.id); setTitle(''); } });
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '220px 1fr', gap: 10, height: '100%' }}>
      <div className="stack"><form className="row" onSubmit={(e) => { e.preventDefault(); if (title) void create.run(); }}><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="새 문서" /><Button type="submit" size="sm">＋</Button></form><Load r={r} empty={(d) => (!d.length ? <span className="faint">문서 없음</span> : null)}>{(d) => <div className="list">{d.map((x) => <button key={x.id} className="list-item" aria-selected={open === x.id} onClick={() => setOpen(x.id)}>{x.title} <span className="faint">seq {x.last_seq}</span></button>)}</div>}</Load></div>
      <div style={{ position: 'relative', minHeight: 160, border: '1px solid var(--border)', borderRadius: 10 }}>{open ? <><Suspense fallback={<Skeleton />}><CrdtEditor documentId={open} onStatus={setStatus} /></Suspense><span className="badge live" style={{ position: 'absolute', right: 8, bottom: 8, zIndex: 5 }}>{status}</span></> : <Empty title="Yjs 공동 편집">문서를 선택하면 다른 연결과 실시간으로 병합됩니다. 다른 사람의 커서는 실제 presence 이벤트가 있을 때만 표시됩니다.</Empty>}</div>
    </div>
  );
}
function NewFile({ wsId, onClose, onCreated }: { wsId: string; onClose: () => void; onCreated: (p: string) => void }) {
  const [path, setPath] = useState('');
  const act = useAction(() => api.put(`/v1/workspaces/${wsId}/files`, { path, content: '', expected_version: null }), { onSuccess: () => { onCreated(path); onClose(); } });
  return <Modal title="새 파일" onClose={onClose} footer={<><Button onClick={onClose}>취소</Button><Button kind="primary" pending={act.pending} disabled={!path} onClick={() => void act.run()}>만들기</Button></>}><Field label="경로 (작업 공간 상대 경로)" hint="절대 경로, .., 드라이브 문자, 예약 이름은 서버가 거절합니다."><input className="input mono" value={path} onChange={(e) => setPath(e.target.value)} placeholder="src/index.ts" autoFocus /></Field>{act.error && <div className="notice bad">{act.error.message}</div>}</Modal>;
}

// ───────────── Terminal Matrix ─────────────
interface TermV { id: string; kind: 'PTY' | 'CI'; state: string; worker_id: string | null; job_id: string | null; controller_id: string | null; created_at: string; shell: string | null }
export function Terminals() {
  const pid = useProjectId();
  const list = useResource<TermV[]>(pid ? `terminals:${pid}` : null, () => api.get(`/v1/projects/${pid}/terminals`), 10_000);
  const workers = useResource<{ id: string; display_name: string; online: boolean; capabilities: string[] }[]>('workers', () => api.get('/v1/workers'), 20_000);
  const jobs = useResource<{ id: string; kind: string; state: string; created_at: string }[]>(pid ? `jobs:${pid}` : null, () => api.get(`/v1/projects/${pid}/jobs`), 15_000);
  const [active, setActive] = useState<string | null>(null);
  const openPty = useAction((worker_id: string) => api.post<TermV>('/v1/terminals', { project_id: pid, kind: 'PTY', worker_id }), { invalidate: [`terminals:${pid}`], onSuccess: (t) => setActive(t.id) });
  const openCi = useAction((job_id: string) => api.post<TermV>('/v1/terminals', { project_id: pid, kind: 'CI', job_id }), { invalidate: [`terminals:${pid}`], onSuccess: (t) => setActive(t.id) });
  if (!pid) return <Empty title="프로젝트를 선택하세요" />;
  const pty = (workers.data ?? []).filter((w) => w.capabilities.includes('pty'));
  const cur = list.data?.find((t) => t.id === active) ?? list.data?.[0];
  return (
    <>
      <PageHead title="터미널 매트릭스" sub="실제 PTY는 'pty' 기능이 검증된 승인 작업자에서만 열립니다. CI 로그는 읽기 전용이며 interactive shell로 오인되지 않도록 구분합니다. 입력은 제어권(controller lease) 보유자만 가능합니다." actions={<>
        <select className="select" style={{ width: 'auto' }} defaultValue="" onChange={(e) => { if (e.target.value) void openPty.run(e.target.value); e.target.value = ''; }} aria-label="PTY 열기"><option value="">＋ PTY 열기…</option>{pty.map((w) => <option key={w.id} value={w.id} disabled={!w.online}>{w.display_name}{w.online ? '' : ' (오프라인)'}</option>)}{!pty.length && <option disabled>PTY 지원 작업자 없음</option>}</select>
        <select className="select" style={{ width: 'auto' }} defaultValue="" onChange={(e) => { if (e.target.value) void openCi.run(e.target.value); e.target.value = ''; }} aria-label="로그 열기"><option value="">＋ 작업 로그(읽기 전용)…</option>{jobs.data?.slice(0, 30).map((j) => <option key={j.id} value={j.id}>{j.kind} · {ko(j.state)} · {fmtDateTime(j.created_at)}</option>)}</select>
      </>} />
      <Load r={list} empty={(d) => (!d.length ? <Empty title="열린 터미널 없음">PC Bridge를 연결하고 PTY를 열거나, 실행 작업의 로그를 읽기 전용으로 여세요.</Empty> : null)}>
        {(d) => <div className="grid" style={{ gridTemplateColumns: '240px minmax(0,1fr)' }}>
          <div className="list card pad0" style={{ padding: 6 }}>{d.map((t) => <button key={t.id} className="list-item" aria-selected={cur?.id === t.id} onClick={() => setActive(t.id)}><div className="stack" style={{ gap: 0 }}><b>{t.kind === 'PTY' ? `PTY ${t.shell ?? ''}` : 'CI 로그'}</b><span className="faint">{fmtDateTime(t.created_at)}</span></div><State s={t.state} /></button>)}</div>
          {cur && <TerminalView t={cur} projectId={pid} />}
        </div>}
      </Load>
    </>
  );
}
function TerminalView({ t, projectId }: { t: TermV; projectId: string }) {
  const [chunks, setChunks] = useState<TermChunk[]>([]);
  const me = useResource<{ principal?: { id: string } }>('me', () => api.me() as never, 60_000);
  const load = useCallback(async () => { const r = await api.get<{ read_only: boolean; events: TermChunk[] }>(`/v1/terminals/${t.id}/events`, { after_seq: chunks.at(-1)?.seq ?? 0 }); setChunks((c) => [...c, ...r.events.filter((e) => !c.some((x) => x.seq === e.seq))]); }, [t.id, chunks]);
  useEffect(() => { setChunks([]); }, [t.id]);
  useEffect(() => { void load(); }, [t.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => onEvent((e) => {
    const p = e.payload as { terminal_id?: string; job_id?: string; chunks?: TermChunk[] };
    if (e.type === 'terminal.output' && p.terminal_id === t.id && p.chunks) setChunks((c) => [...c, ...p.chunks!.filter((x) => !c.some((y) => y.seq === x.seq))]);
    if (e.type === 'job.output' && t.kind === 'CI' && p.job_id === t.job_id) void load();
  }), [t.id, t.kind, t.job_id, load]);
  const control = useAction((take: boolean) => api.post(`/v1/terminals/${t.id}/control`, { take }), { invalidate: [`terminals:${projectId}`] });
  const close = useAction(() => api.post(`/v1/terminals/${t.id}/close`, {}), { invalidate: [`terminals:${projectId}`] });
  const isController = t.controller_id && me.data?.principal?.id === t.controller_id;
  const readOnly = t.kind === 'CI' || !isController || !['STARTING', 'CONNECTED'].includes(t.state);
  return (
    <Card pad={false} title={<>{t.kind === 'CI' ? <Badge>읽기 전용 CI 로그</Badge> : <Badge tone="live">Interactive PTY</Badge>} <State s={t.state} /></>} actions={<>{t.kind === 'PTY' && <Button size="sm" pending={control.pending} onClick={() => void control.run(!isController)}>{isController ? '제어권 반납' : '제어권 가져오기'}</Button>}<Button size="sm" kind="danger-ghost" pending={close.pending} onClick={() => void close.run()}>종료</Button></>}>
      <div style={{ height: 420, display: 'flex' }}><Suspense fallback={<Skeleton />}><XTerm chunks={chunks} readOnly={readOnly} onInput={(d) => void api.post(`/v1/terminals/${t.id}/input`, { data: d }).catch((e) => toast((e as Error).message, 'bad'))} /></Suspense></div>
      <div className="faint" style={{ padding: '6px 14px' }}>{t.kind === 'PTY' ? (isController ? '제어권 보유 중 — 입력이 작업자에게 전달됩니다. 사용자 조작이 AI보다 우선합니다.' : `제어권: ${t.controller_id ?? '없음'} — 입력 불가`) : '이 로그는 재생이며 명령을 다시 실행하지 않습니다.'} · 이벤트 {chunks.length}개</div>
    </Card>
  );
}

// ───────────── GitHub ─────────────
export function GitHub() {
  const pid = useProjectId();
  const caps = useResource<{ features: { github_app: boolean } }>('caps', () => api.capabilities() as never, 60_000);
  const [repo, setRepo] = useState('');
  const [inst, setInst] = useState('');
  const bind = useAction(() => api.post('/v1/github/bindings', { project_id: pid, repo_full_name: repo, installation_id: inst ? Number(inst) : undefined }), { onSuccess: () => toast('바인딩을 저장했습니다 (UNVERIFIED — 검증 필요)', 'ok') });
  const verify = useAction(() => api.post<{ full_name: string; private: boolean }>('/v1/git/verify', { project_id: pid }), { onSuccess: (r) => toast(`${r.full_name} 검증됨 (private=${r.private})`, 'ok') });
  return (
    <>
      <PageHead title="GitHub" sub="사용자가 승인한 비공개 저장소만 연결합니다. 설치 토큰은 AI에게 노출하지 않고 중앙 broker가 작업별 최소 권한으로 사용합니다. main 병합은 품질 게이트(독립 검토·commit 일치·필수 체크)를 통과해야 합니다." />
      {!caps.data?.features.github_app && <div className="notice warn" style={{ marginBottom: 16 }}>GitHub App이 설정되지 않았습니다(GITHUB_APP_ID / GITHUB_APP_PRIVATE_KEY Worker Secret). 브랜치·PR·병합 요청은 시뮬레이션하지 않고 <code>NOT_CONFIGURED</code>로 거절됩니다. 설정 방법: docs/GITHUB_SETUP.md</div>}
      <div className="grid cols-2">
        <Card title="저장소 바인딩"><div className="stack"><Field label="저장소 (owner/name)"><input className="input mono" value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="tray/ai-workstation" /></Field><Field label="GitHub App installation ID"><input className="input mono" value={inst} onChange={(e) => setInst(e.target.value)} /></Field><div className="row"><Button kind="primary" pending={bind.pending} disabled={!repo || !pid} onClick={() => void bind.run()}>저장</Button><Button pending={verify.pending} disabled={!pid} onClick={() => void verify.run()}>비공개·접근 검증</Button></div>{verify.error && <ErrorState error={verify.error} />}</div></Card>
        <Card title="브랜치·PR 규칙"><ul className="muted" style={{ margin: 0, paddingLeft: 18 }}><li>브랜치: <code>ai/&lt;agent-id&gt;/&lt;task-id&gt;</code>, 기준 commit 고정</li><li>PR 본문: 요구사항·변경 요약·검증 명령/결과·리스크·관련 작업</li><li>검토 후 head가 바뀌면 이전 승인은 무효</li><li>webhook: 원시 body HMAC 서명 검증, delivery ID 중복 제거</li><li>워크플로 권한 read-only 기본, pull_request_target 미사용</li></ul></Card>
      </div>
      <Card title="작업별 브랜치·commit (서버 기록)" className="" ><TaskBranches projectId={pid} /></Card>
    </>
  );
}
function TaskBranches({ projectId }: { projectId: string | null }) {
  const r = useResource<{ id: string; title: string; branch: string | null; submitted_commit: string | null; state: string }[]>(projectId ? `tasks:${projectId}` : null, async () => (await api.tasks(projectId!, {})).items as never, 15_000);
  return <Load r={r} empty={(d) => (!d.length ? <span className="faint">작업 없음</span> : null)}>{(d) => <div className="table-wrap"><table className="table"><thead><tr><th>작업</th><th>브랜치</th><th>제출 commit</th><th>상태</th></tr></thead><tbody>{d.map((t) => <tr key={t.id}><td>{t.title}</td><td className="mono">{t.branch ?? '—'}</td><td className="mono">{t.submitted_commit ?? '—'}</td><td><State s={t.state} /></td></tr>)}</tbody></table></div>}</Load>;
}

// ───────────── Build / Test centers ─────────────
interface JobV { id: string; kind: string; recipe: string | null; state: string; state_reason: string | null; exit_code: number | null; commit_sha: string | null; worker_id: string | null; created_at: string; started_at: string | null; finished_at: string | null; duration_ms: number | null; output_hash: string | null; output_bytes: number; masked_secrets: number; command: { executable: string; args: string[] }; test_summary: { passed: number; failed: number; skipped: number; flaky: number; total: number } | null; routing: { matching: unknown[] } | null }
export function Builds({ kind = 'build' }: { kind?: 'build' | 'test' }) {
  const pid = useProjectId();
  const jobs = useResource<JobV[]>(pid ? `jobs:${pid}` : null, () => api.get(`/v1/projects/${pid}/jobs`, { limit: 200 }), 8_000);
  const [sel, setSel] = useState<string | null>(null);
  const [req, setReq] = useState(false);
  if (!pid) return <Empty title="프로젝트를 선택하세요" />;
  const mine = (jobs.data ?? []).filter((j) => (kind === 'build' ? ['build', 'ci', 'execution'].includes(j.kind) : j.kind === 'test'));
  const ok = mine.filter((j) => j.state === 'SUCCEEDED').length, bad = mine.filter((j) => ['FAILED', 'TIMED_OUT'].includes(j.state)).length;
  const durations = mine.filter((j) => j.duration_ms).map((j) => j.duration_ms! / 1000);
  const tests = mine.reduce((a, j) => { const s = j.test_summary; if (s) { a.passed += s.passed; a.failed += s.failed; a.skipped += s.skipped; a.flaky += s.flaky; } return a; }, { passed: 0, failed: 0, skipped: 0, flaky: 0 });
  return (
    <>
      <PageHead title={kind === 'build' ? '빌드 센터' : '테스트 센터'} sub={kind === 'build' ? '빌드 성공·테스트 성공·앱 실행·실기기 설치는 각각 별도로 기록됩니다. 도구가 없으면 BLOCKED_TOOLCHAIN으로 표시하며 확장자 변경을 빌드로 인정하지 않습니다.' : '실패한 테스트는 숨기지 않고 자동으로 수정 작업이 생성됩니다. 테스트 삭제·무력화는 별도 검토 대상입니다.'} actions={<Button kind="primary" onClick={() => setReq(true)}>＋ {kind === 'build' ? '빌드' : '테스트'} 요청</Button>} />
      <div className="grid cols-4">
        <Kpi label="성공" value={ok} tone="success" /><Kpi label="실패" value={bad} tone={bad ? 'danger' : undefined} /><Kpi label="대기/실행" value={mine.filter((j) => ['QUEUED', 'WAITING_WORKER', 'CLAIMED', 'RUNNING'].includes(j.state)).length} /><Kpi label="성공률" value={ok + bad ? Math.round((ok / (ok + bad)) * 100) : null} unit="%" sub={ok + bad ? undefined : '분모 0 → N/A'} />
      </div>
      <div className="grid cols-2" style={{ marginTop: 16 }}>
        <Card title="소요 시간 분포 (초)"><Histogram values={durations} unit="s" /></Card>
        {kind === 'test' ? <Card title="테스트 결과"><Donut data={[{ label: '통과', value: tests.passed }, { label: '실패', value: tests.failed }, { label: '건너뜀', value: tests.skipped }, { label: 'flaky', value: tests.flaky }]} center="케이스" /></Card> : <Card title="종류별"><BarChart data={['build', 'ci', 'execution'].map((k) => ({ label: k, value: mine.filter((j) => j.kind === k).length }))} /></Card>}
      </div>
      <Card title="실행 기록" className="">
        <Load r={jobs} empty={() => (!mine.length ? <Empty title="기록 없음">요청하면 승인된 작업자 또는 유한 CI로 라우팅됩니다. 사용량을 알 수 없는 유료 가능 자원은 보류됩니다.</Empty> : null)}>
          {() => <div className="table-wrap"><table className="table"><thead><tr><th>ID</th><th>명령</th><th>상태</th><th>exit</th><th>commit</th><th>소요</th><th>출력</th><th>생성</th></tr></thead><tbody>{mine.map((j) => <tr key={j.id} style={{ cursor: 'pointer' }} onClick={() => setSel(j.id)}><td className="mono">{j.id.slice(-8)}</td><td className="mono ellipsis" style={{ maxWidth: 260 }}>{j.command.executable} {j.command.args.join(' ')}</td><td><State s={j.state} title={j.state_reason ?? undefined} />{j.state_reason && <div className="faint" style={{ maxWidth: 260 }}>{j.state_reason}</div>}</td><td className="num">{j.exit_code ?? '—'}</td><td className="mono">{j.commit_sha?.slice(0, 8) ?? '—'}</td><td className="num">{j.duration_ms ? `${(j.duration_ms / 1000).toFixed(1)}s` : '—'}</td><td>{bytes(j.output_bytes)}{j.masked_secrets > 0 && <Badge tone="warn">마스킹 {j.masked_secrets}</Badge>}</td><td className="faint">{fmtDateTime(j.created_at)}</td></tr>)}</tbody></table></div>}
        </Load>
      </Card>
      {kind === 'build' && <Card title="빌드 시간 분포 (박스 플롯)"><BoxPlot groups={['build', 'execution', 'ci'].map((k) => ({ label: k, values: mine.filter((j) => j.kind === k && j.duration_ms).map((j) => j.duration_ms! / 1000) }))} /></Card>}
      {sel && <JobDetail id={sel} onClose={() => setSel(null)} />}
      {req && <RequestJob projectId={pid} kind={kind} onClose={() => setReq(false)} />}
    </>
  );
}
function JobDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const j = useResource<JobV & { tests: { suite: string; case_id: string; outcome: string; duration_ms: number | null; message: string | null }[] }>(`job:${id}`, () => api.get(`/v1/execution/jobs/${id}`), 5_000);
  const out = useResource<{ seq: number; channel: string; data: string }[]>(`job:${id}:out`, () => api.get(`/v1/execution/jobs/${id}/output`, { limit: 2000 }), 5_000);
  const cancel = useAction(() => api.post(`/v1/execution/jobs/${id}/cancel`, { reason: '소유자 취소(웹)' }), { invalidate: [`job:${id}`] });
  const rerun = useAction(() => api.post(`/v1/execution/jobs/${id}/rerun`, {}), { onSuccess: () => toast('같은 명세로 재실행을 요청했습니다', 'ok') });
  const lines = useMemo(() => (out.data ?? []).flatMap((o) => o.data.split('\n').map((l) => ({ l, ch: o.channel }))), [out.data]);
  return (
    <Modal wide title="실행 상세" onClose={onClose}>
      <Load r={j}>{(d) => <div className="stack">
        <div className="row wrap"><State s={d.state} /><span className="mono">{d.command.executable} {d.command.args.join(' ')}</span></div>
        <div className="grid cols-3"><Kpi label="exit code" value={d.exit_code} /><Kpi label="소요(초)" value={d.duration_ms ? Math.round(d.duration_ms / 100) / 10 : null} /><Kpi label="출력" value={d.output_bytes} unit="B" /></div>
        <div className="faint mono">작업자 {d.worker_id ?? '—'} · commit {d.commit_sha ?? '—'} · output sha256 {d.output_hash ?? '—'}</div>
        {d.state_reason && <div className="notice info">{d.state_reason}</div>}
        <div className="row"><Button kind="danger-ghost" pending={cancel.pending} disabled={['SUCCEEDED', 'FAILED', 'STOP_CONFIRMED', 'TIMED_OUT'].includes(d.state)} onClick={() => void cancel.run()}>취소 요청</Button><Button pending={rerun.pending} onClick={() => void rerun.run()}>재실행</Button></div>
        {d.tests.length > 0 && <div className="table-wrap" style={{ maxHeight: 220 }}><table className="table"><thead><tr><th>suite</th><th>case</th><th>결과</th><th>ms</th></tr></thead><tbody>{d.tests.map((t, i) => <tr key={i}><td>{t.suite}</td><td>{t.case_id}{t.message && <div className="faint mono">{t.message}</div>}</td><td><Badge tone={t.outcome === 'passed' ? 'ok' : t.outcome === 'failed' ? 'bad' : 'warn'}>{t.outcome}</Badge></td><td className="num">{t.duration_ms ?? '—'}</td></tr>)}</tbody></table></div>}
        <div className="term" style={{ height: 300, padding: 0 }}><VirtualList items={lines} rowHeight={18} height={300} stickToBottom render={(x) => <div style={{ padding: '0 10px', whiteSpace: 'pre', color: x.ch === 'stderr' ? '#F87171' : undefined, fontFamily: 'var(--mono)', fontSize: 12 }}>{x.l}</div>} /></div>
      </div>}</Load>
    </Modal>
  );
}
function RequestJob({ projectId, kind, onClose }: { projectId: string; kind: 'build' | 'test'; onClose: () => void }) {
  const [f, setF] = useState({ executable: kind === 'test' ? 'npm' : 'npm', args: kind === 'test' ? 'test' : 'run build', commit: '', platform: '', suite: '', timeout: 900 });
  const act = useAction(() => api.post(kind === 'build' ? '/v1/builds' : '/v1/tests', { project_id: projectId, command: { executable: f.executable, args: f.args.split(' ').filter(Boolean), timeout_seconds: f.timeout }, commit_sha: f.commit || undefined, requires: f.platform ? { platform: f.platform } : undefined, ...(kind === 'test' ? { test_suite: f.suite || undefined } : {}) }), { invalidate: [`jobs:${projectId}`], onSuccess: (r) => { const s = (r as JobV).state; toast(`요청됨 — ${ko(s)}${(r as JobV).state_reason ? `: ${(r as JobV).state_reason}` : ''}`, s === 'BLOCKED' ? 'bad' : 'ok'); onClose(); } });
  return <Modal title={kind === 'build' ? '빌드 요청' : '테스트 요청'} onClose={onClose} footer={<><Button onClick={onClose}>취소</Button><Button kind="primary" pending={act.pending} onClick={() => void act.run()}>요청</Button></>}>
    <div className="notice info">명령은 셸 문자열이 아닌 실행 파일 + 인수(argv)로 전달됩니다. 셸 문자열·신뢰되지 않는 코드는 격리 검증된 작업자와 R4 승인이 필요합니다.</div>
    <div className="grid cols-2"><Field label="실행 파일"><input className="input mono" value={f.executable} onChange={(e) => setF({ ...f, executable: e.target.value })} /></Field><Field label="인수 (공백 구분)"><input className="input mono" value={f.args} onChange={(e) => setF({ ...f, args: e.target.value })} /></Field></div>
    <div className="grid cols-2"><Field label="commit SHA"><input className="input mono" value={f.commit} onChange={(e) => setF({ ...f, commit: e.target.value })} /></Field><Field label="플랫폼"><select className="select" value={f.platform} onChange={(e) => setF({ ...f, platform: e.target.value })}><option value="">무관</option><option value="windows">Windows</option><option value="linux">Linux</option><option value="macos">macOS</option></select></Field></div>
    <div className="grid cols-2">{kind === 'test' && <Field label="suite"><input className="input" value={f.suite} onChange={(e) => setF({ ...f, suite: e.target.value })} /></Field>}<Field label="제한 시간(초)"><input className="input" type="number" value={f.timeout} onChange={(e) => setF({ ...f, timeout: Number(e.target.value) })} /></Field></div>
    {act.error && <ErrorState error={act.error} />}
  </Modal>;
}

// ───────────── Artifacts ─────────────
interface ArtV { id: string; name: string; format: string; size: number; sha256: string; signing_state: string; validation_state: string; job_id: string | null; commit_sha: string | null; platform: string | null; created_at: string; data_class: string }
export function Artifacts() {
  const pid = useProjectId();
  const r = useResource<ArtV[]>(pid ? `artifacts:${pid}` : null, () => api.get(`/v1/projects/${pid}/artifacts`), 15_000);
  const [prog, setProg] = useState<string | null>(null);
  const [del, setDel] = useState<null>(null);
  void del; void setDel;
  if (!pid) return <Empty title="프로젝트를 선택하세요" />;
  const upload = async (files: FileList | null) => {
    for (const f of [...(files ?? [])]) {
      if (f.size > 32 * 1024 * 1024) { toast(`${f.name}: 32MB 초과 — PC Bridge/외부 저장소를 사용하세요`, 'bad'); continue; }
      try { setProg(`${f.name} 해시 계산 중…`); const b = new Uint8Array(await f.arrayBuffer()); await api.upload(pid, f.name, b, { onProgress: (d, t) => setProg(`${f.name} ${d}/${t} 청크`) }); toast(`${f.name} 업로드·해시 검증 완료`, 'ok'); }
      catch (e) { toast(`${f.name}: ${(e as Error).message}`, 'bad'); }
    }
    setProg(null); r.reload();
  };
  return (
    <>
      <PageHead title="결과물" sub="모든 결과물은 크기·SHA-256·형식·서명 상태·빌드 연결을 기록합니다. 다운로드는 5분 단일 사용 티켓으로 이루어지고 수신 후 해시를 다시 검증합니다." actions={<label className="btn primary" style={{ cursor: 'pointer' }}>＋ 업로드 (청크·재개 지원)<input type="file" hidden multiple onChange={(e) => void upload(e.target.files)} /></label>} />
      {prog && <div className="notice info" style={{ marginBottom: 12 }}>{prog}</div>}
      <Load r={r} empty={(d) => (!d.length ? <Empty title="결과물 없음">빌드 job이 결과물을 업로드하거나, 직접 업로드하세요.</Empty> : null)}>
        {(d) => <div className="card pad0 table-wrap"><table className="table"><thead><tr><th>이름</th><th>형식</th><th>크기</th><th>SHA-256</th><th>서명</th><th>검증</th><th>연결</th><th /></tr></thead><tbody>{d.map((a) => <tr key={a.id}><td><b>{a.name}</b><div className="faint">{fmtDateTime(a.created_at)} · {a.data_class}</div></td><td>{a.format}</td><td className="num">{bytes(a.size)}</td><td className="mono" title={a.sha256}>{a.sha256.slice(0, 16)}…</td><td><Badge tone={a.signing_state === 'UNSIGNED' ? 'warn' : 'ok'}>{a.signing_state === 'UNSIGNED' ? '미서명' : a.signing_state}</Badge></td><td><Badge tone="ok">{a.validation_state}</Badge></td><td className="faint">{a.job_id ? `job …${a.job_id.slice(-6)}` : ''}{a.commit_sha ? ` · ${a.commit_sha.slice(0, 7)}` : ''}</td><td><DownloadBtn a={a} /></td></tr>)}</tbody></table></div>}
      </Load>
    </>
  );
}
function DownloadBtn({ a }: { a: ArtV }) {
  const act = useAction(async () => {
    const f = await api.download(a.id);
    const url = URL.createObjectURL(new Blob([f.bytes as BlobPart], { type: 'application/octet-stream' }));
    const el = document.createElement('a');
    el.href = url; el.download = a.name.replace(/[\\/:*?"<>|]/g, '_'); el.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return f;
  }, { onSuccess: () => toast('다운로드 완료 · SHA-256 일치 확인', 'ok') });
  return <Button size="sm" pending={act.pending} onClick={() => void act.run()}>다운로드</Button>;
}
export { Confirm };
