import { useEffect, useState } from 'react';

/** `now` (DEV harness override) freezes the display; without it the clock self-ticks. */
export function Clock({ now: override }: { now?: Date }) {
  const [selfNow, setSelfNow] = useState(() => new Date());
  useEffect(() => {
    if (override) return; // controlled by the harness → don't self-tick
    const t = window.setInterval(() => setSelfNow(new Date()), 1000);
    return () => window.clearInterval(t);
  }, [override]);

  const now = override ?? selfNow;
  const ampm = now.getHours() >= 12 ? 'PM' : 'AM';
  const h = now.getHours() % 12 || 12;
  const m = now.getMinutes().toString().padStart(2, '0');
  const s = now.getSeconds().toString().padStart(2, '0');

  return (
    <div className="clock">
      {h}:{m}
      <span className="sec">:{s}</span>
      <span className="ampm">{ampm}</span>
    </div>
  );
}
