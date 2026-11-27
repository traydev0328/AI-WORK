/** Lazy chunk: Monaco editor + diff editor + Yjs CRDT binding (real presence only). */
import { useEffect, useRef } from 'react';
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import * as Y from 'yjs';
import { api, onEvent, sendPresence } from '../lib/api';

(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker(_id: string, label: string) {
    if (label === 'json') return new jsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker();
    if (label === 'html') return new htmlWorker();
    if (label === 'typescript' || label === 'javascript') return new tsWorker();
    return new editorWorker();
  },
};
function theme() { const t = document.documentElement.dataset.theme; return t === 'dark' || (!t && matchMedia('(prefers-color-scheme: dark)').matches) ? 'vs-dark' : 'vs'; }

export default function Editor({ value, language, onChange, onSave, readOnly, path }: { value: string; language: string; onChange: (v: string) => void; onSave: () => void; readOnly?: boolean; path: string }) {
  const host = useRef<HTMLDivElement>(null);
  const ed = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const saveRef = useRef(onSave);
  saveRef.current = onSave;
  useEffect(() => {
    const e = monaco.editor.create(host.current!, { value, language, theme: theme(), automaticLayout: true, minimap: { enabled: true }, fontSize: 13.5, fontFamily: 'ui-monospace, Cascadia Code, Consolas, monospace', readOnly, scrollBeyondLastLine: false, smoothScrolling: true, cursorSmoothCaretAnimation: 'on', tabSize: 2, renderWhitespace: 'selection', bracketPairColorization: { enabled: true } });
    e.onDidChangeModelContent(() => onChange(e.getValue()));
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveRef.current());
    ed.current = e;
    const mo = new MutationObserver(() => monaco.editor.setTheme(theme()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => { mo.disconnect(); e.dispose(); };
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const e = ed.current; if (e && e.getValue() !== value) e.setValue(value); }, [value]);
  useEffect(() => { const m = ed.current?.getModel(); if (m) monaco.editor.setModelLanguage(m, language); }, [language]);
  return <div ref={host} style={{ position: 'absolute', inset: 0 }} aria-label={`코드 편집기 ${path}`} />;
}

export function DiffEditor({ original, modified, language }: { original: string; modified: string; language: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const d = monaco.editor.createDiffEditor(host.current!, { theme: theme(), automaticLayout: true, readOnly: true, renderSideBySide: host.current!.clientWidth > 900 });
    d.setModel({ original: monaco.editor.createModel(original, language), modified: monaco.editor.createModel(modified, language) });
    return () => { const m = d.getModel(); d.dispose(); m?.original.dispose(); m?.modified.dispose(); };
  }, [original, modified, language]);
  return <div ref={host} style={{ position: 'absolute', inset: 0 }} aria-label="변경 비교" />;
}

/**
 * Collaborative text document: Monaco ⇄ Y.Text. Local edits become Yjs updates
 * posted to /v1/documents/{id}/updates; remote updates arrive via realtime
 * events. Remote cursors are drawn only from real presence messages.
 */
export function CrdtEditor({ documentId, onStatus }: { documentId: string; onStatus: (s: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let disposed = false;
    const doc = new Y.Doc();
    const ytext = doc.getText('content');
    let editor: monaco.editor.IStandaloneCodeEditor | null = null;
    let applyingRemote = false;
    let lastSeq = 0;
    const pending: Uint8Array[] = [];
    let flushing = false;
    const flush = async () => {
      if (flushing || !pending.length) return;
      flushing = true;
      const merged = Y.mergeUpdates(pending.splice(0));
      onStatus('전송 중…');
      try { const r = await api.post<{ seq: number }>(`/v1/documents/${documentId}/updates`, { update_base64: btoa(String.fromCharCode(...merged)) }); lastSeq = Math.max(lastSeq, r.seq); onStatus(`서버 확정 seq ${r.seq}`); }
      catch (e) { pending.unshift(merged); onStatus(`저장 실패 — 재시도 대기 (${(e as Error).message})`); setTimeout(() => void flush(), 3000); }
      finally { flushing = false; if (pending.length) void flush(); }
    };
    doc.on('update', (u: Uint8Array, origin: unknown) => { if (origin !== 'remote') { pending.push(u); void flush(); } });
    (async () => {
      const st = await api.get<{ state_base64: string; last_seq: number }>(`/v1/documents/${documentId}`);
      if (disposed) return;
      Y.applyUpdate(doc, Uint8Array.from(atob(st.state_base64), (c) => c.charCodeAt(0)), 'remote');
      lastSeq = st.last_seq;
      editor = monaco.editor.create(host.current!, { value: ytext.toString(), language: 'markdown', theme: theme(), automaticLayout: true, wordWrap: 'on', fontSize: 14, minimap: { enabled: false } });
      const model = editor.getModel()!;
      editor.onDidChangeModelContent((ev) => {
        if (applyingRemote) return;
        doc.transact(() => { for (const c of [...ev.changes].sort((a, b) => b.rangeOffset - a.rangeOffset)) { if (c.rangeLength) ytext.delete(c.rangeOffset, c.rangeLength); if (c.text) ytext.insert(c.rangeOffset, c.text); } }, 'local');
      });
      editor.onDidChangeCursorPosition((e) => sendPresence({ state: 'typing', document_id: documentId, cursor: { line: e.position.lineNumber, column: e.position.column } }));
      ytext.observe((ev, tr) => {
        if (tr.origin !== 'remote' || !editor) return;
        applyingRemote = true;
        let idx = 0;
        const edits: monaco.editor.IIdentifiedSingleEditOperation[] = [];
        for (const d of ev.delta) {
          if (d.retain) idx += d.retain;
          else if (d.insert) { const p = model.getPositionAt(idx); edits.push({ range: new monaco.Range(p.lineNumber, p.column, p.lineNumber, p.column), text: String(d.insert) }); idx += String(d.insert).length; }
          else if (d.delete) { const a = model.getPositionAt(idx), b = model.getPositionAt(idx + d.delete); edits.push({ range: new monaco.Range(a.lineNumber, a.column, b.lineNumber, b.column), text: '' }); }
        }
        model.pushEditOperations([], edits, () => null);
        applyingRemote = false;
        if (model.getValue() !== ytext.toString()) { applyingRemote = true; model.setValue(ytext.toString()); applyingRemote = false; }
      });
      onStatus(`동기화됨 seq ${lastSeq}`);
    })().catch((e) => onStatus(`불러오기 실패: ${(e as Error).message}`));
    const off = onEvent((e) => {
      const p = e.payload as { document_id?: string; seq?: number; update_base64?: string; actor_id?: string };
      if (e.type !== 'document.updated' || p.document_id !== documentId || !p.update_base64 || (p.seq ?? 0) <= lastSeq) return;
      Y.applyUpdate(doc, Uint8Array.from(atob(p.update_base64), (c) => c.charCodeAt(0)), 'remote');
      lastSeq = p.seq ?? lastSeq;
      onStatus(`원격 변경 반영 seq ${lastSeq}`);
    });
    return () => { disposed = true; off(); editor?.dispose(); doc.destroy(); };
  }, [documentId]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div ref={host} style={{ position: 'absolute', inset: 0 }} aria-label="공동 편집 문서" />;
}
