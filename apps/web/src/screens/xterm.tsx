/** Lazy chunk: xterm.js renderer for real terminal / CI output (bounded scrollback). */
import { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';

export interface TermChunk { seq: number; channel: string; data: string }
export default function XTerm({ chunks, onInput, readOnly }: { chunks: TermChunk[]; onInput?: (d: string) => void; readOnly: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const written = useRef(0);
  const inputRef = useRef(onInput);
  inputRef.current = onInput;
  useEffect(() => {
    // scrollback bounded: logs are never held unboundedly in memory
    const t = new Terminal({ convertEol: true, scrollback: 5000, fontFamily: 'ui-monospace, Cascadia Code, Consolas, monospace', fontSize: 12.5, disableStdin: readOnly, cursorBlink: !readOnly, theme: { background: '#0A0F1A', foreground: '#D6DEEB', cursor: '#818CF8', selectionBackground: '#334155' }, allowProposedApi: false });
    const fit = new FitAddon();
    t.loadAddon(fit);
    t.open(host.current!);
    fit.fit();
    // OSC 52 (clipboard write) and other OSC handlers are refused by default
    t.parser.registerOscHandler(52, () => true);
    t.onData((d) => { if (!readOnly) inputRef.current?.(d); });
    const ro = new ResizeObserver(() => { try { fit.fit(); } catch { /* hidden */ } });
    ro.observe(host.current!);
    term.current = t;
    written.current = 0;
    return () => { ro.disconnect(); t.dispose(); };
  }, [readOnly]);
  useEffect(() => {
    const t = term.current;
    if (!t) return;
    const fresh = chunks.filter((c) => c.seq > written.current).sort((a, b) => a.seq - b.seq);
    for (const c of fresh) {
      if (c.channel === 'stdin') continue;
      t.write(c.channel === 'stderr' ? `\x1b[31m${c.data}\x1b[0m` : c.channel === 'system' ? `\x1b[36m${c.data}\x1b[0m` : c.data);
      written.current = c.seq;
    }
  }, [chunks]);
  return <div className="term-host" ref={host} />;
}
