import { type PointerEvent, useState } from 'react';
import { t } from '../../lib/i18n.ts';
import { intents, session } from '../../state/session.ts';
import { isMobile } from '../../state/ui.ts';
import { type Lift, QueueRow } from './QueueRow.tsx';
import { type Placed, playingFrom, useQueue } from './useQueue.ts';

/** Queue: Now playing / Next in queue, matching Spotify's sectioning. */
export function Queue() {
  // The queue is the session's, so the panel is the same on every device;
  // every edit names an entry, never a position another device may have moved.
  const { current, index, length, queued, fromContext, reload } = useQueue();
  const context = session.use((s) => s?.context ?? null);
  const ctxName = context ? playingFrom(context).name : null;
  const [drag, setDrag] = useState<Placed | null>(null); // the row being dragged
  const [over, setOver] = useState<number | null>(null); // the queue position it is over
  const [dy, setDy] = useState(0); // phone: how far the lifted row has moved
  const phone = isMobile.use();

  const move = (entryId: string, toPos: number) => void intents.queueMove(entryId, toPos).then(reload, reload);
  const settle = () => { setDrag(null); setOver(null); setDy(0); };

  // Phone reorder: the handle captures the pointer; the lifted row follows the
  // finger, the rows it passes shift aside, release moves the track.
  const handleDown = (row: Placed) => (e: PointerEvent<HTMLElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    const { pos } = row;
    const y0 = e.clientY;
    let target = pos, raf = 0, lastY = y0;
    try { el.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    const rowH = el.closest('.qrow')?.getBoundingClientRect().height || 64;
    setDrag(row); setOver(pos); setDy(0);
    const onMove = (ev: globalThis.PointerEvent) => {
      lastY = ev.clientY;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const d = lastY - y0;
        setDy(d);
        // Target = the slot the row's centre is over, one row per rowH of travel.
        const clamped = Math.max(index + 1, Math.min(length - 1, pos + Math.round(d / rowH)));
        if (clamped !== target) { target = clamped; setOver(clamped); }
      });
    };
    const onUp = () => {
      el.removeEventListener('pointermove', onMove); el.removeEventListener('pointerup', onUp); el.removeEventListener('pointercancel', onUp);
      if (raf) cancelAnimationFrame(raf);
      if (target !== pos) move(row.entry.id, target);
      settle();
    };
    el.addEventListener('pointermove', onMove); el.addEventListener('pointerup', onUp); el.addEventListener('pointercancel', onUp);
  };
  // Per-row lift state for the phone drag: the dragged row carries dy, rows
  // between it and the target slot shift one row the other way.
  const liftFor = (pos: number): Lift | null => {
    if (!phone || !drag) return null;
    if (pos === drag.pos) return { dragging: true, dy };
    const rowH = 64;
    if (over != null && over > drag.pos && pos > drag.pos && pos <= over) return { shift: -rowH };
    if (over != null && over < drag.pos && pos < drag.pos && pos >= over) return { shift: rowH };
    return { shift: 0 };
  };

  if (!length) {
    return (
      <div style={{ padding: '32px 0', textAlign: 'center' }}>
        <h2 style={{ fontSize: 16, fontWeight: 700, margin: '0 0 8px' }}>{t('Add to your queue')}</h2>
        <p className="qrow-sub" style={{ margin: 0 }}>{t('Play an album or playlist, or use “Add to queue” on any song.')}</p>
      </div>
    );
  }

  const row = (p: Placed) => (
    <QueueRow
      key={p.entry.id} entry={p.entry} menu pos={p.pos}
      onHandleDown={phone ? handleDown(p) : undefined} lift={liftFor(p.pos)}
      drag={{
        over: over === p.pos && !!drag && drag.pos !== p.pos,
        dragging: drag?.pos === p.pos,
        onDragStart: () => setDrag(p),
        onDragOver: (e) => { e.preventDefault(); setOver(p.pos); },
        onDrop: (e) => { e.preventDefault(); if (drag && drag.pos !== p.pos) move(drag.entry.id, p.pos); settle(); },
        onDragEnd: settle,
      }}
    />
  );
  // "Clear queue" takes out what was queued by hand; the rest of what was picked plays on.
  const clear = () => void intents.queueRemove(queued.map((p) => p.entry.id)).then(reload, reload);

  return (
    <>
      {current && (
        <section>
          <div className="section-head" style={{ marginBottom: 8 }}><h2>{t('Now playing')}</h2></div>
          <QueueRow entry={current} active menu />
        </section>
      )}
      {queued.length > 0 && (
        <section>
          <div className="section-head" style={{ marginBottom: 8 }}>
            <h2>{t('Next in queue')}</h2>
            <button className="linkish" onClick={clear}>{t('Clear queue')}</button>
          </div>
          {queued.map(row)}
        </section>
      )}
      {fromContext.length > 0 && (
        <section>
          <div className="section-head" style={{ marginBottom: 8 }}>
            <h2>{ctxName ? t('Next from: {name}', { name: ctxName }) : t('Next up')}</h2>
            {!phone && <span className="qrow-sub">{fromContext.length}</span>}
          </div>
          {fromContext.slice(0, 80).map(row)}
        </section>
      )}
      {!queued.length && !fromContext.length && <p className="qrow-sub" style={{ padding: '12px 0' }}>{t('End of the queue.')}</p>}
    </>
  );
}
