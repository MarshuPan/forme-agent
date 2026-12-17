import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';

export function mountReadout(host: HTMLElement) {
  const screen = new Terminal({
    disableStdin: true, convertEol: true, scrollback: 2000,
    fontFamily: 'Consolas, "Liberation Mono", monospace', fontSize: 13, lineHeight: 1.25,
    theme: { background: '#202123', foreground: '#f7f7f7', cursor: '#202123', cursorAccent: '#f7f7f7' },
  });
  let disposed = false;
  let writeInFlight = false;
  let displayedTranscript = '';
  let latestTranscript = '';
  function flushTranscript() {
    if (disposed || writeInFlight || latestTranscript === displayedTranscript) return;
    const before = screen.buffer.active;
    const readingBack = before.viewportY < before.baseY;
    const savedRow = before.viewportY;
    const replaced = !latestTranscript.startsWith(displayedTranscript);
    const suffix = replaced ? latestTranscript : latestTranscript.slice(displayedTranscript.length);
    if (replaced) screen.reset();
    displayedTranscript = latestTranscript;
    if (!suffix) return;
    writeInFlight = true;
    screen.write(suffix, () => {
      if (disposed) return;
      writeInFlight = false;
      if (readingBack && replaced) screen.scrollToLine(Math.min(savedRow, screen.buffer.active.baseY));
      flushTranscript();
    });
  }
  const sizing = new FitAddon();
  const measure = () => { if (host.clientWidth && host.clientHeight) sizing.fit(); };
  const bounds = new ResizeObserver(measure);
  function dispose() {
    disposed = true;
    bounds.disconnect();
    screen.dispose();
    host.replaceChildren();
  }
  try {
    screen.loadAddon(sizing);
    screen.open(host);
    bounds.observe(host);
    measure();
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    dispose,
    display(text: string) {
      latestTranscript = text;
      flushTranscript();
    },
  };
}
