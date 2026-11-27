export const fmtTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Seoul' }) : '—');
export const fmtDateTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString('ko-KR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Seoul' }) : '—');
export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '기록 없음';
  const s = Math.round((now - Date.parse(iso)) / 1000);
  if (s < 5) return '방금';
  if (s < 60) return `${s}초 전`;
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  return `${Math.floor(s / 86400)}일 전`;
}
export function until(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '—';
  const s = Math.round((Date.parse(iso) - now) / 1000);
  if (s <= 0) return '만료됨';
  if (s < 60) return `${s}초 후`;
  if (s < 3600) return `${Math.floor(s / 60)}분 후`;
  return `${Math.floor(s / 3600)}시간 후`;
}
export function bytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '— / 미확인';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, x = n;
  while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; }
  return `${x.toFixed(i ? 1 : 0)} ${u[i]}`;
}
export const short = (id: string | null | undefined, n = 6) => (id ? `${id.split('_')[0]}…${id.slice(-n)}` : '—');
export const STATE_TONE: Record<string, 'ok' | 'warn' | 'bad' | 'info' | 'live' | ''> = {
  COMPLETED: 'ok', VERIFIED: 'ok', SUCCEEDED: 'ok', ACTIVE: 'ok', APPROVED: 'ok', CLOSED: 'ok', STOP_CONFIRMED: 'ok', ONLINE: 'ok', CONNECTED: 'ok',
  RUNNING: 'live', CLAIMED: 'live', IN_PROGRESS: 'live', OPEN: 'live', TESTING: 'live', REVIEWING: 'live', CHECKPOINTING: 'live',
  READY: 'info', ASSIGNED: 'info', REVIEW_REQUESTED: 'info', DECISION_PENDING: 'info', SCHEDULED: 'info', PENDING: 'warn', PENDING_APPROVAL: 'warn', HELD: 'warn',
  WAITING_DEPENDENCY: 'warn', WAITING_WORKER: 'warn', RATE_LIMITED: 'warn', PAUSED: 'warn', FIX_REQUIRED: 'warn', CANCEL_REQUESTED: 'warn', STOP_PENDING: 'warn', STOP_UNCONFIRMED: 'bad', HANDOFF: 'info',
  FAILED: 'bad', BLOCKED: 'bad', REJECTED: 'bad', REVOKED: 'bad', SUSPENDED: 'bad', TIMED_OUT: 'bad', EXPIRED: 'bad', CANCELED: '', ARCHIVED: '', OFFLINE: '', NEVER_CONNECTED: '',
};
export const STATE_KO: Record<string, string> = {
  CREATED: '생성', READY: '준비', ASSIGNED: '배정', CLAIMED: '점유', RUNNING: '실행 중', CHECKPOINTING: '체크포인트', PAUSED: '일시정지', RATE_LIMITED: '한도 대기', BLOCKED: '차단',
  REVIEW_REQUESTED: '검토 요청', REVIEWING: '검토 중', TESTING: '테스트 중', FIX_REQUIRED: '수정 필요', RETRYING: '재시도', HANDOFF: '인계', VERIFIED: '검증됨', COMPLETED: '완료', FAILED: '실패',
  CANCELED: '취소', ARCHIVED: '보관', WAITING_DEPENDENCY: '선행 대기', OPEN: '진행 가능', IN_PROGRESS: '진행 중', DECISION_PENDING: '결정 대기', CLOSED: '종료', SCHEDULED: '예정', DRAFT: '초안',
  PENDING: '대기', APPROVED: '승인', REJECTED: '거절', HELD: '보류', CONSUMED: '사용됨', ACTIVE: '활성', SUSPENDED: '정지', REVOKED: '철회', PENDING_APPROVAL: '승인 대기',
  QUEUED: '대기열', WAITING_WORKER: '작업자 대기', SUCCEEDED: '성공', CANCEL_REQUESTED: '취소 요청', STOP_CONFIRMED: '종료 확인', STOP_UNCONFIRMED: '종료 미확인', TIMED_OUT: '시간 초과', BLOCKED_TOOLCHAIN: '도구 없음',
  ONLINE: '온라인', OFFLINE: '오프라인', NEVER_CONNECTED: '미연결', READ_ONLY: '읽기 전용', CONNECTED: '연결됨', STARTING: '시작 중', EXITED: '종료', STOP_PENDING: '중지 대기',
  PROPOSED: '제안', UNVERIFIED: '미검증', CONFLICTED: '충돌', SUPERSEDED: '대체됨', SELF_REPORTED: '자기 신고', CONNECTION_VERIFIED: '연결 확인', PROVIDER_VERIFIED: '제공업체 확인',
};
export const ko = (s: string | null | undefined) => (s ? STATE_KO[s] ?? s : '—');
export function aiAccent(provider: string | null | undefined, accent?: string | null): string {
  if (accent) return accent;
  const p = (provider ?? '').toLowerCase();
  if (p.includes('openai') || p.includes('chatgpt')) return 'var(--ai-chatgpt)';
  if (p.includes('anthropic') || p.includes('claude')) return 'var(--ai-claude)';
  if (p.includes('google') || p.includes('gemini')) return 'var(--ai-gemini)';
  return 'var(--ai-other)';
}
export function hashCode(s: string) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h); }
