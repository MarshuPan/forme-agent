import { useEffect, useRef, useState } from 'react';
import '@xterm/xterm/css/xterm.css';
import type { mountReadout } from '../terminal-view.ts';

export function TerminalOutput({ value, plain }: { value: string; plain: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [readout, setReadout] = useState<ReturnType<typeof mountReadout> | null>(null);
  const lines = Math.min(13, Math.max(3, value.split('\n').length + 1));

  useEffect(() => {
    const node = host.current;
    if (!node) return;
    let closed = false;
    let view: ReturnType<typeof mountReadout> | undefined;
    void import('../terminal-view.ts').then(({ mountReadout }) => {
      if (closed) return;
      node.hidden = false;
      view = mountReadout(node);
      setReadout(view);
    }).catch(() => { if (!closed) node.hidden = true; });
    return () => { closed = true; view?.dispose(); };
  }, []);

  useEffect(() => { readout?.display(value); }, [readout, value]);
  return <section className="terminal-result" aria-label="只读终端">
    <div ref={host} aria-hidden="true" hidden={!readout} style={{ height: lines * 17 + 4 }}/>
    <pre className={readout ? 'sr-only' : undefined}>{plain}</pre>
  </section>;
}
