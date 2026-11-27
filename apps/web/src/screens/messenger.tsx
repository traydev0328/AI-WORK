import { useEffect, useMemo, useRef, useState } from 'react';
import type { Message, Room } from '@aiw/sdk';
import { idempotencyKey } from '@aiw/sdk';
import { api, invalidate, onEvent, presence, sendPresence, toast, useAction, useProjectId, useResource, useStore, ui } from '../lib/api';
import { navigate, useRoute } from '../lib/router';
import { fmtDateTime, fmtTime, ko } from '../lib/format';
import { AgentAvatar, Badge, Button, Card, Empty, ErrorState, Field, Load, Modal, PageHead, SafeText, Skeleton, State } from '../ui/kit';

interface Draft { id: string; body: string; reply_to?: string; key: string; state: 'LOCAL_DRAFT' | 'SENDING' | 'FAILED'; error?: string; at: string }
const draftKey = (room: string) => `aiw.draft.${room}`;
function loadDrafts(room: string): Draft[] { try { return JSON.parse(localStorage.getItem(draftKey(room)) ?? '[]'); } catch { return []; } }
function saveDrafts(room: string, d: Draft[]) { try { localStorage.setItem(draftKey(room), JSON.stringify(d)); } catch { /* storage unavailable */ } }

export function Messenger() {
  const pid = useProjectId();
  const route = useRoute();
  const rooms = useResource<Room[]>(pid ? `rooms:${pid}` : null, () => api.rooms(pid!), 15_000);
  const roomId = route.query.room ?? rooms.data?.[0]?.id ?? null;
  const room = rooms.data?.find((r) => r.id === roomId) ?? null;
  const [showRooms, setShowRooms] = useState(false);
  const [newRoom, setNewRoom] = useState(false);
  if (!pid) return <Empty title="프로젝트를 선택하세요" />;
  return (
    <div className={`chat with-insp ${showRooms ? 'rooms-open' : ''}`} style={{ height: '100%' }}>
      <aside className="chat-rooms" aria-label="방 목록">
        <div className="row between" style={{ padding: '4px 4px 10px' }}><b>방</b><Button size="sm" onClick={() => setNewRoom(true)}>＋</Button></div>
        <Load r={rooms}>{(d) => <div className="list">{d.map((r) => (
          <button key={r.id} className="list-item" aria-selected={r.id === roomId} onClick={() => { navigate('/messenger', { room: r.id }); setShowRooms(false); }}>
            <span aria-hidden style={{ width: 22, textAlign: 'center' }}>{r.kind === 'meeting' ? '◎' : r.kind === 'task' ? '☑' : r.kind === 'general' ? '✦' : '#'}</span>
            <div className="stack" style={{ gap: 0, minWidth: 0, flex: 1 }}><b className="ellipsis">{r.title}</b><span className="faint ellipsis">{r.last_message ? `${r.last_message.author.display_name}: ${r.last_message.body ?? '(삭제됨)'}` : '메시지 없음'}</span></div>
            {r.unread > 0 && <span className="badge info" aria-label={`읽지 않음 ${r.unread}`}>{r.unread > 99 ? '99+' : r.unread}</span>}
          </button>))}</div>}</Load>
      </aside>
      {room ? <Conversation key={room.id} room={room} projectId={pid} onShowRooms={() => setShowRooms(true)} /> : <div className="chat-main"><Empty title="방을 선택하세요" /></div>}
      <aside className="inspector" aria-label="방 정보" style={{ animation: 'none' }}>{room && <RoomInspector room={room} projectId={pid} />}</aside>
      {newRoom && <NewRoom projectId={pid} onClose={() => setNewRoom(false)} />}
    </div>
  );
}

/** Max messages kept in the DOM while following the live tail; older ones are re-fetched on demand. */
const LIVE_WINDOW = 200;

function Conversation({ room, projectId, onShowRooms }: { room: Room; projectId: string; onShowRooms: () => void }) {
  const [items, setItems] = useState<Message[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [trimmedBefore, setTrimmedBefore] = useState<number | null>(null); // seq of the oldest kept message after trimming
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>(() => loadDrafts(room.id));
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const online = useStore(ui, (s) => s.online);
  const pres = useStore(presence, (s) => s.byActor);
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const members = useResource(`summary:${projectId}`, () => api.summary(projectId), 30_000);
  const names = useMemo(() => Object.fromEntries(((members.data as { members?: { principal_id: string; display_name: string }[] })?.members ?? []).map((m) => [m.principal_id, m.display_name])), [members.data]);

  const loadInitial = async () => {
    setLoading(true); setError(null);
    try { const p = await api.messages(room.id, { limit: 60 }); setItems(p.items); setCursor(p.next_cursor); setTrimmedBefore(null); } catch (e) { setError(e as Error); } finally { setLoading(false); }
  };
  useEffect(() => { void loadInitial(); }, [room.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // live events: append in seq order, dedupe by id, reflect edits/deletes
  useEffect(() => onEvent((e) => {
    const p = e.payload as { room_id?: string; message?: Message; message_id?: string };
    if (p.room_id !== room.id) return;
    if ((e.type === 'message.created' || e.type === 'message.edited') && p.message) setItems((cur) => { const m = p.message!; const i = cur.findIndex((x) => x.id === m.id); if (i >= 0) { const c = [...cur]; c[i] = m; return c; } return [...cur, m].sort((a, b) => a.seq - b.seq); });
    if (e.type === 'message.deleted') setItems((cur) => cur.map((x) => (x.id === p.message_id ? { ...x, state: 'DELETED', body: null } : x)));
  }), [room.id]);
  useEffect(() => { if (atBottom.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight; }, [items.length, drafts.length]);
  // bounded DOM while following the live tail (soak test UI-013 found unbounded growth otherwise)
  useEffect(() => {
    if (!atBottom.current || items.length <= LIVE_WINDOW) return;
    const kept = items.slice(-LIVE_WINDOW);
    setItems(kept);
    setTrimmedBefore(kept[0].seq);
  }, [items]);
  useEffect(() => { const last = items.at(-1); if (last && last.seq > room.last_read_seq) void api.post(`/v1/rooms/${room.id}/read`, { last_read_seq: last.seq }).then(() => invalidate(`rooms:${projectId}`)).catch(() => undefined); }, [items, room.id, room.last_read_seq, projectId]);
  useEffect(() => { saveDrafts(room.id, drafts); }, [drafts, room.id]);

  const sendDraft = async (d: Draft) => {
    setDrafts((cur) => cur.map((x) => (x.id === d.id ? { ...x, state: 'SENDING' } : x)));
    try {
      const r = await api.send(room.id, d.body, d.reply_to ? { reply_to: d.reply_to } : {}, d.key);
      setItems((cur) => (cur.some((x) => x.id === r.message.id) ? cur : [...cur, r.message].sort((a, b) => a.seq - b.seq)));
      setDrafts((cur) => cur.filter((x) => x.id !== d.id));
    } catch (e) {
      const err = e as { code?: string; message?: string; status?: number };
      const offline = err.code === 'NETWORK' || err.code === 'TIMEOUT';
      setDrafts((cur) => cur.map((x) => (x.id === d.id ? { ...x, state: offline ? 'LOCAL_DRAFT' : 'FAILED', error: err.message } : x)));
    }
  };
  // reconnect → resend local drafts with the same idempotency key (exactly-once on the server)
  useEffect(() => { if (online) drafts.filter((d) => d.state === 'LOCAL_DRAFT').forEach((d) => void sendDraft(d)); }, [online]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = () => {
    const body = text.trim();
    if (!body) return;
    const d: Draft = { id: crypto.randomUUID(), body, reply_to: replyTo?.id, key: idempotencyKey(), state: online ? 'SENDING' : 'LOCAL_DRAFT', at: new Date().toISOString() };
    setDrafts((cur) => [...cur, d]);
    setText(''); setReplyTo(null);
    if (online) void sendDraft(d);
  };
  const hasOlder = !!cursor || trimmedBefore !== null;
  const older = async () => {
    if (!hasOlder) return;
    const el = scroller.current!;
    const h = el.scrollHeight;
    const p = trimmedBefore !== null ? await api.messages(room.id, { before_seq: trimmedBefore, limit: 60 }) : await api.messages(room.id, { cursor: cursor!, limit: 60 });
    setItems((cur) => [...p.items.filter((m) => !cur.some((c) => c.id === m.id)), ...cur]);
    setCursor(p.next_cursor);
    setTrimmedBefore(null);
    requestAnimationFrame(() => { el.scrollTop = el.scrollHeight - h; });
  };
  const typing = Object.entries(pres).filter(([, v]) => v.room_id === room.id && v.state === 'typing' && Date.now() - Date.parse(v.at) < 6000);
  const byId = useMemo(() => new Map(items.map((m) => [m.id, m])), [items]);
  return (
    <section className="chat-main" aria-label={`${room.title} 대화`}>
      <header className="chat-head">
        <Button kind="ghost" size="sm" onClick={onShowRooms} aria-label="방 목록" className="show-mobile-only">← 방</Button>
        <div className="stack" style={{ gap: 0, flex: 1, minWidth: 0 }}><b className="ellipsis">{room.title}</b><span className="faint ellipsis">{room.topic ?? (room.kind === 'meeting' ? '회의 방 — 참가한 AI만 발언 가능' : '프로젝트 방')}</span></div>
        {room.meeting_id && <Button size="sm" onClick={() => navigate(`/meetings/${room.meeting_id}`)}>회의 상세</Button>}
      </header>
      <div className="chat-scroll" ref={scroller} onScroll={(e) => { const el = e.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; if (el.scrollTop < 40 && hasOlder) void older(); }} role="log" aria-live="polite">
        {loading && <Skeleton lines={6} />}
        {error && <ErrorState error={error as never} retry={() => void loadInitial()} />}
        {hasOlder && <div style={{ textAlign: 'center' }}><Button size="sm" kind="ghost" onClick={() => void older()}>이전 메시지 더 보기</Button></div>}
        {!loading && !items.length && !drafts.length && <Empty title="아직 메시지가 없습니다">이 방의 메시지는 인증된 실제 세션에서만 작성됩니다. 서버 상태 알림은 SYSTEM으로 구분됩니다.</Empty>}
        {items.map((m, i) => <MessageRow key={m.id} m={m} prev={items[i - 1]} parent={m.reply_to ? byId.get(m.reply_to) : undefined} names={names} onReply={() => setReplyTo(m)} />)}
        {drafts.map((d) => (
          <div key={d.id} className={`msg ${d.state === 'FAILED' ? 'failed' : 'pending'}`}>
            <span className="avatar" style={{ background: 'var(--accent-soft)' }}>나</span>
            <div><div className="meta"><b>나</b><Badge tone={d.state === 'FAILED' ? 'bad' : 'warn'}>{d.state === 'LOCAL_DRAFT' ? '로컬 임시 저장(미전송)' : d.state === 'SENDING' ? '전송 중' : '전송 실패'}</Badge>{d.state !== 'SENDING' && <Button size="sm" kind="ghost" onClick={() => void sendDraft(d)}>재시도</Button>}<Button size="sm" kind="ghost" onClick={() => setDrafts((c) => c.filter((x) => x.id !== d.id))}>삭제</Button></div><div className="body">{d.body}</div>{d.error && <div className="faint">{d.error}</div>}</div>
          </div>))}
        {typing.length > 0 && <div className="faint" aria-live="polite">{typing.map(([, v]) => v.name).join(', ')} 입력 중…</div>}
      </div>
      <form className="composer" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        {!online && <div className="notice warn">오프라인입니다. 작성한 메시지는 LOCAL_DRAFT로 보관되었다가 연결되면 같은 멱등 키로 한 번만 전송됩니다.</div>}
        {replyTo && <div className="row between notice"><span className="ellipsis">↩ {replyTo.author.display_name}: {replyTo.body}</span><Button size="sm" kind="ghost" onClick={() => setReplyTo(null)}>취소</Button></div>}
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <textarea className="textarea" rows={2} value={text} maxLength={32000} placeholder="메시지 (Markdown, @이름으로 멘션, Enter 전송 · Shift+Enter 줄바꿈)" aria-label="메시지 입력"
            onChange={(e) => { setText(e.target.value); sendPresence({ state: 'typing', room_id: room.id }); }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} />
          <Button kind="primary" type="submit" disabled={!text.trim()}>전송</Button>
        </div>
      </form>
    </section>
  );
}

function MessageRow({ m, prev, parent, names, onReply }: { m: Message; prev?: Message; parent?: Message; names: Record<string, string>; onReply: () => void }) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(m.body ?? '');
  const edit = useAction(() => api.patch(`/v1/messages/${m.id}`, { body: val, expected_revision: m.revision }), { onSuccess: () => setEditing(false) });
  const del = useAction(() => api.del(`/v1/messages/${m.id}`));
  if (m.author.kind === 'system') return <div className="msg system" role="note"><div><span className="bubble"><b>SYSTEM</b> · <SafeText text={m.body ?? ''} /> <span className="faint">{fmtTime(m.created_at)}</span></span></div></div>;
  const grouped = prev && prev.author.id === m.author.id && Date.parse(m.created_at) - Date.parse(prev.created_at) < 120_000 && !m.reply_to;
  const mine = m.author.kind === 'owner';
  return (
    <article className="msg" aria-label={`${m.author.display_name} ${fmtTime(m.created_at)}`}>
      {grouped ? <span /> : m.author.kind === 'agent' ? <AgentAvatar id={m.author.id} name={m.author.display_name} /> : <span className="avatar" style={{ background: 'var(--accent-soft)', color: 'var(--accent)', fontWeight: 700 }}>나</span>}
      <div style={{ minWidth: 0 }}>
        {!grouped && <div className="meta"><b>{m.author.display_name}</b><Badge tone={m.author.kind === 'agent' ? 'info' : ''}>{m.author.kind === 'agent' ? `AI${m.connection ? ` · ${m.connection}` : ''}` : '사용자'}</Badge><span title={m.created_at}>{fmtDateTime(m.created_at)}</span><span className="faint">#{m.seq}</span>{m.state === 'EDITED' && <span title={`revision ${m.revision}`}>(수정됨)</span>}</div>}
        {parent && <div className="reply">↩ {parent.author.display_name}: {(parent.body ?? '(삭제됨)').slice(0, 120)}</div>}
        {m.state === 'DELETED' ? <div className="body faint">(삭제된 메시지 — tombstone)</div> : editing ? (
          <div className="stack"><textarea className="textarea" value={val} onChange={(e) => setVal(e.target.value)} /><div className="row"><Button size="sm" kind="primary" pending={edit.pending} onClick={() => void edit.run()}>저장</Button><Button size="sm" onClick={() => setEditing(false)}>취소</Button></div>{edit.error?.code === 'VERSION_CONFLICT' && <span className="faint">다른 곳에서 먼저 수정되었습니다.</span>}</div>
        ) : <div className="body"><SafeText text={m.body ?? ''} mentionNames={names} /></div>}
        {m.refs.length > 0 && <div className="row wrap" style={{ marginTop: 4 }}>{m.refs.map((r) => <Badge key={r.id} tone="info">{r.type}: {r.label ?? r.id}</Badge>)}</div>}
        <div className="row" style={{ gap: 2, marginTop: 2 }}>
          <Button size="sm" kind="ghost" onClick={onReply} aria-label="답장">↩ 답장</Button>
          {mine && m.state !== 'DELETED' && <Button size="sm" kind="ghost" onClick={() => setEditing(true)}>수정</Button>}
          {mine && m.state !== 'DELETED' && <Button size="sm" kind="ghost" pending={del.pending} onClick={() => { if (confirm('메시지를 삭제할까요? 내용은 지워지고 tombstone만 남습니다.')) void del.run(); }}>삭제</Button>}
        </div>
      </div>
    </article>
  );
}

function RoomInspector({ room, projectId }: { room: Room; projectId: string }) {
  const pinned = useResource<Message[]>(`messages:${room.id}:pinned`, () => api.get(`/v1/rooms/${room.id}/pinned`), 30_000);
  const inbox = useResource<{ id: number; kind: string; ref_id: string; state: string; created_at: string }[]>(`inbox:${projectId}`, () => api.get(`/v1/projects/${projectId}/inbox`), 30_000);
  const [q, setQ] = useState('');
  const search = useResource<Message[]>(q.length >= 2 ? `msgsearch:${projectId}:${q}` : null, () => api.get(`/v1/projects/${projectId}/messages/search`, { q }), 10_000);
  return (
    <div className="stack">
      <Card title="방 정보"><div className="stack" style={{ gap: 4 }}><span><b>{room.title}</b></span><span className="faint">유형: {room.kind} · seq {room.last_seq}</span>{room.task_id && <a href={`#/tasks/${room.task_id}`}>연결된 작업 →</a>}</div></Card>
      <Card title="검색"><input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="2자 이상" aria-label="메시지 검색" />{search.data && <div className="list" style={{ marginTop: 8 }}>{search.data.slice(0, 20).map((m) => <a key={m.id} className="list-item" href={`#/messenger?room=${m.room_id}`}><span className="ellipsis"><b>{m.author.display_name}</b> {m.body}</span></a>)}{!search.data.length && <span className="faint">결과 없음</span>}</div>}</Card>
      <Card title="고정 메시지"><Load r={pinned} empty={(d) => (!d.length ? <span className="faint">없음</span> : null)}>{(d) => <div className="list">{d.map((m) => <div key={m.id} className="faint">📌 {m.author.display_name}: {m.body?.slice(0, 100)}</div>)}</div>}</Load></Card>
      <Card title="내게 온 전달"><Load r={inbox} empty={(d) => (!d.length ? <span className="faint">없음</span> : null)}>{(d) => <div className="list">{d.slice(0, 10).map((x) => <div key={x.id} className="row between"><span className="faint">{x.kind}</span><State s={x.state} /></div>)}</div>}</Load></Card>
    </div>
  );
}

function NewRoom({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [topic, setTopic] = useState('');
  const act = useAction(() => api.post<Room>('/v1/rooms', { project_id: projectId, title, topic: topic || undefined }), { invalidate: [`rooms:${projectId}`], onSuccess: (r) => { navigate('/messenger', { room: r.id }); onClose(); } });
  return <Modal title="새 방" onClose={onClose} footer={<><Button onClick={onClose}>취소</Button><Button kind="primary" pending={act.pending} disabled={!title} onClick={() => void act.run()}>만들기</Button></>}><Field label="이름"><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} autoFocus /></Field><Field label="주제"><input className="input" value={topic} onChange={(e) => setTopic(e.target.value)} maxLength={500} /></Field></Modal>;
}

// ───────────────────────── Meetings ─────────────────────────
interface MeetingV { id: string; room_id: string; title: string; type: string; purpose: string; state: string; agenda: { ordinal: number; topic: string; state: string }[]; budget: { messages: number; messages_used: number; time_s: number; deadline: string | null }; members: { agent_id: string; display_name: string; accent: string | null; attendance: string; connected: boolean; spoke_count: number }[]; decisions: { id: string; proposition: string; state: string; high_risk: boolean; evidence_refs: string[]; votes: { voter_id: string; choice: string; rationale: string | null; evidence_refs: string[] }[]; resolution: Record<string, unknown> | null }[]; summary: Record<string, any> | null; halt_reason: string | null; created_at: string; closed_at: string | null; agenda_version: number }
const ATT: Record<string, [string, string]> = { SPOKE: ['ok', '실제 발언'], CONNECTED: ['live', '연결됨(참가)'], JOINED_NOT_CONNECTED: ['warn', '참가했으나 미연결'], INVITED_CONNECTED: ['info', '초대됨·연결됨'], ABSENT: ['', '부재'], LEFT: ['', '퇴장'] };

export function Meetings() {
  const pid = useProjectId();
  const route = useRoute();
  const id = route.path.split('/')[2];
  const list = useResource<MeetingV[]>(pid ? `meetings:${pid}` : null, () => api.get(`/v1/projects/${pid}/meetings`), 15_000);
  const [creating, setCreating] = useState(route.query.new === '1');
  if (!pid) return <Empty title="프로젝트를 선택하세요" />;
  if (id) return <MeetingDetail id={id} projectId={pid} />;
  return (
    <>
      <PageHead title="회의" sub="참석은 증거 기반입니다: 초대됨 · 연결됨 · 실제 발언 · 부재를 구분합니다. 투표는 의견 집계이며 사실 판정이 아닙니다." actions={<Button kind="primary" onClick={() => setCreating(true)}>＋ 새 회의</Button>} />
      <Load r={list} empty={(d) => (!d.length ? <Empty title="회의가 없습니다" action={<Button kind="primary" onClick={() => setCreating(true)}>회의 만들기</Button>}>안건·참가 AI·발언/시간 예산을 정해 회의를 열면, 연결된 AI가 join 후 발언합니다.</Empty> : null)}>
        {(d) => <div className="grid cols-auto">{d.map((m) => (
          <a key={m.id} className="card hover stack" href={`#/meetings/${m.id}`} style={{ color: 'inherit', textDecoration: 'none' }}>
            <div className="row between"><b className="ellipsis">{m.title}</b><State s={m.state} /></div>
            <span className="faint">{m.type} · {fmtDateTime(m.created_at)}</span>
            <div className="progress" title="발언 예산 사용"><i style={{ width: `${(m.budget.messages_used / m.budget.messages) * 100}%` }} /></div>
            <span className="faint">발언 {m.budget.messages_used}/{m.budget.messages} · 결정 {m.decisions.length}건</span>
            <div className="row wrap">{m.members.map((x) => <span key={x.agent_id} title={ATT[x.attendance]?.[1]}><AgentAvatar id={x.agent_id} name={`${x.display_name} — ${ATT[x.attendance]?.[1]}`} accent={x.accent} online={x.connected} size="sm" /></span>)}</div>
          </a>))}</div>}
      </Load>
      {creating && <NewMeeting projectId={pid} onClose={() => { setCreating(false); navigate('/meetings'); }} />}
    </>
  );
}

function MeetingDetail({ id, projectId }: { id: string; projectId: string }) {
  const r = useResource<MeetingV>(`meeting:${id}`, () => api.meeting(id) as unknown as Promise<MeetingV>, 10_000);
  const [prop, setProp] = useState('');
  const [closeOpen, setCloseOpen] = useState(false);
  const propose = useAction((b: Record<string, unknown>) => api.post(`/v1/meetings/${id}/decisions`, b), { invalidate: [`meeting:${id}`], onSuccess: () => setProp('') });
  const vote = useAction((b: Record<string, unknown>) => api.post(`/v1/meetings/${id}/votes`, b), { invalidate: [`meeting:${id}`] });
  return (
    <Load r={r}>{(m) => (
      <>
        <PageHead title={m.title} sub={<>{m.type} · {m.purpose}</>} actions={<><State s={m.state} /><Button onClick={() => navigate('/messenger', { room: m.room_id })}>회의 방 열기</Button>{!['CLOSED', 'CANCELED', 'EXPIRED'].includes(m.state) && <Button kind="primary" onClick={() => setCloseOpen(true)}>회의 종료·회의록</Button>}</>} />
        {m.halt_reason && <div className="notice warn" style={{ marginBottom: 12 }}>자동 중단: {m.halt_reason}</div>}
        <div className="grid cols-3">
          <Card title="참석 (증거 기반)">
            <div className="list">{m.members.map((x) => <div key={x.agent_id} className="row between"><span className="row"><AgentAvatar id={x.agent_id} name={x.display_name} accent={x.accent} online={x.connected} size="sm" />{x.display_name}</span><Badge tone={ATT[x.attendance]?.[0]}>{ATT[x.attendance]?.[1]} · {x.spoke_count}</Badge></div>)}{!m.members.length && <span className="faint">초대된 AI 없음</span>}</div>
          </Card>
          <Card title={`안건 (v${m.agenda_version})`}><ol style={{ margin: 0, paddingLeft: 18 }}>{m.agenda.map((a) => <li key={a.ordinal} style={{ marginBottom: 4 }}>{a.topic} <State s={a.state} /></li>)}</ol></Card>
          <Card title="예산"><div className="stack"><div><span className="faint">발언</span><div className="progress"><i style={{ width: `${(m.budget.messages_used / m.budget.messages) * 100}%` }} /></div><span className="num">{m.budget.messages_used}/{m.budget.messages}</span></div><span className="faint">시간 예산 {Math.round(m.budget.time_s / 60)}분 · 마감 {fmtDateTime(m.budget.deadline)}</span></div></Card>
        </div>
        <Card title="결정" className="" actions={null}>
          <div className="stack">
            {m.decisions.map((d) => {
              const ap = d.votes.filter((v) => v.choice === 'approve').length, rj = d.votes.filter((v) => v.choice === 'reject').length;
              return (
                <div key={d.id} className="card" style={{ background: 'var(--sunken)' }}>
                  <div className="row between"><b>{d.proposition}</b><div className="row">{d.high_risk && <Badge tone="bad">고위험 → 소유자 판단</Badge>}<State s={d.state === 'PROPOSED' ? 'PENDING' : d.state === 'ACCEPTED' ? 'APPROVED' : d.state} /></div></div>
                  <div className="faint">근거: {d.evidence_refs.length ? d.evidence_refs.join(', ') : '없음 (근거 없는 결정은 사실로 취급되지 않음)'}</div>
                  <div className="row wrap" style={{ marginTop: 6 }}><Badge tone="ok">찬성 {ap}</Badge><Badge tone="bad">반대 {rj}</Badge>{d.votes.filter((v) => v.choice === 'reject' && v.rationale).map((v, i) => <span key={i} className="faint">반대 의견: {v.rationale}</span>)}</div>
                  {d.state === 'PROPOSED' && <div className="row" style={{ marginTop: 8 }}><Button size="sm" kind="primary" pending={vote.pending} onClick={() => void vote.run({ decision_id: d.id, choice: 'approve', rationale: '소유자 승인' })}>소유자 승인</Button><Button size="sm" kind="danger-ghost" pending={vote.pending} onClick={() => void vote.run({ decision_id: d.id, choice: 'reject', rationale: '소유자 거절' })}>거절</Button></div>}
                </div>
              );
            })}
            {!m.decisions.length && <span className="faint">아직 결정 제안이 없습니다.</span>}
            {!['CLOSED', 'CANCELED', 'EXPIRED'].includes(m.state) && <form className="row" onSubmit={(e) => { e.preventDefault(); if (prop.trim()) void propose.run({ proposition: prop.trim() }); }}><input className="input" value={prop} onChange={(e) => setProp(e.target.value)} placeholder="결정안 제안 (근거는 회의 방에서 메시지로 첨부)" /><Button pending={propose.pending} type="submit">제안</Button></form>}
          </div>
        </Card>
        {m.summary && <Card title="회의록"><div className="stack"><Badge tone={m.summary.kind === 'rule_based' ? 'warn' : 'info'}>{m.summary.kind === 'rule_based' ? '규칙 기반 목록 (AI 요약 아님)' : '참가자 제출 요약'}</Badge>{m.summary.text && <SafeText text={m.summary.text} />}<span className="faint">{m.summary.note}</span>{m.summary.source && <span className="faint">원문: 메시지 {m.summary.source.message_count}건 (seq {m.summary.source.first_seq}–{m.summary.source.last_seq})</span>}{m.summary.followup_task_ids?.length > 0 && <div className="row wrap">{m.summary.followup_task_ids.map((t: string) => <a key={t} className="badge info" href={`#/tasks/${t}`}>후속 작업 →</a>)}</div>}</div></Card>}
        {closeOpen && <CloseMeeting id={id} projectId={projectId} onClose={() => setCloseOpen(false)} />}
      </>
    )}</Load>
  );
}

function CloseMeeting({ id, projectId, onClose }: { id: string; projectId: string; onClose: () => void }) {
  const [summary, setSummary] = useState('');
  const [follow, setFollow] = useState('');
  const act = useAction(() => api.post(`/v1/meetings/${id}/close`, { summary: summary || undefined, summary_author: summary ? 'owner' : undefined, followups: follow.split('\n').map((x) => x.trim()).filter(Boolean).map((t) => ({ title: t, objective: t })) }), { invalidate: [`meeting:${id}`, `meetings:${projectId}`, `tasks:${projectId}`], onSuccess: () => { toast('회의를 종료했습니다', 'ok'); onClose(); } });
  return <Modal title="회의 종료" onClose={onClose} footer={<><Button onClick={onClose}>취소</Button><Button kind="primary" pending={act.pending} onClick={() => void act.run()}>종료</Button></>}><div className="notice info">요약을 비워두면 서버는 가짜 요약을 만들지 않고 규칙 기반 안건/결정/반대 의견 목록만 기록합니다.</div><Field label="요약 (선택, 소유자 작성)"><textarea className="textarea" value={summary} onChange={(e) => setSummary(e.target.value)} /></Field><Field label="후속 작업 (줄마다 하나)"><textarea className="textarea" value={follow} onChange={(e) => setFollow(e.target.value)} /></Field></Modal>;
}

function NewMeeting({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const summary = useResource(`summary:${projectId}`, () => api.summary(projectId), 30_000);
  const agents = ((summary.data as { members?: { principal_id: string; kind: string; display_name: string }[] })?.members ?? []).filter((m) => m.kind === 'agent');
  const [f, setF] = useState({ title: '', type: 'planning', purpose: '', agenda: '', participants: [] as string[], message_budget: 100, time: 60 });
  const act = useAction(() => api.post<MeetingV>('/v1/meetings', { project_id: projectId, title: f.title, type: f.type, purpose: f.purpose, agenda: f.agenda.split('\n').map((x) => x.trim()).filter(Boolean), participants: f.participants, message_budget: f.message_budget, time_budget_minutes: f.time }), { invalidate: [`meetings:${projectId}`, `rooms:${projectId}`], onSuccess: (m) => navigate(`/meetings/${m.id}`) });
  return (
    <Modal wide title="새 회의" onClose={onClose} footer={<><Button onClick={onClose}>취소</Button><Button kind="primary" pending={act.pending} disabled={!f.title || !f.purpose || !f.agenda.trim()} onClick={() => void act.run()}>회의 열기</Button></>}>
      <div className="grid cols-2"><Field label="제목"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field><Field label="유형"><select className="select" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{['kickoff', 'planning', 'architecture', 'development', 'design', 'debugging', 'security', 'review', 'emergency', 'standup', 'handoff', 'release', 'retrospective'].map((t) => <option key={t}>{t}</option>)}</select></Field></div>
      <Field label="목적"><input className="input" value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })} /></Field>
      <Field label="안건 (줄마다 하나)"><textarea className="textarea" value={f.agenda} onChange={(e) => setF({ ...f, agenda: e.target.value })} /></Field>
      <Field label="참가 AI" hint="오프라인 AI는 초대만 되고 실제 참석으로 표시되지 않습니다.">{agents.length ? <div className="row wrap">{agents.map((a) => <label key={a.principal_id} className="check"><input type="checkbox" checked={f.participants.includes(a.principal_id)} onChange={(e) => setF({ ...f, participants: e.target.checked ? [...f.participants, a.principal_id] : f.participants.filter((x) => x !== a.principal_id) })} />{a.display_name}</label>)}</div> : <span className="faint">이 프로젝트에 AI 멤버가 없습니다 — 초대 후 승인하세요.</span>}</Field>
      <div className="grid cols-2"><Field label="발언 예산"><input className="input" type="number" min={1} max={2000} value={f.message_budget} onChange={(e) => setF({ ...f, message_budget: Number(e.target.value) })} /></Field><Field label="시간 예산(분)"><input className="input" type="number" min={1} max={1440} value={f.time} onChange={(e) => setF({ ...f, time: Number(e.target.value) })} /></Field></div>
    </Modal>
  );
}
export { ko };
