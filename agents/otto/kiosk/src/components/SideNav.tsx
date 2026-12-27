import { hasAlarm, installation, lightsRoute } from '../installation';
import type { NavKey } from '../types';

function Icon({ k }: { k: NavKey }) {
  const p: Record<NavKey, string> = {
    home: 'M3 11l9-8 9 8 M5 9v11h14V9',
    week: 'M3 4h18v17H3z M3 9h18 M9 9v12 M15 9v12',
    messages: 'M4 5h16v11H8l-4 4V5z',
    notes: 'M6 3h9l4 4v14H6z M9 9h7 M9 13h7 M9 17h4',
    room: 'M9 18h6 M10 21h4 M12 3a6 6 0 00-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0012 3z',
    skins: 'M12 3l9 9-9 9-9-9z',
    learn: 'M3 4h18v16H3z M7 9l3 3-3 3 M13 15h4',
    settings: 'M12 9a3 3 0 100 6 3 3 0 000-6 M12 2v3 M12 19v3 M4 6l2 2 M18 16l2 2 M20 6l-2 2 M6 16l-2 2',
  };
  return (
    <svg className="gi" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={p[k]} />
    </svg>
  );
}

// Static mini of OttoFace — same geometry/proportions as the big one.
function OttoMark() {
  return (
    <svg className="mark" viewBox="0 0 240 240" fill="none">
      <line x1="120" y1="46" x2="120" y2="30" stroke="var(--cyan)" strokeWidth="6" strokeLinecap="round" />
      <circle cx="120" cy="26" r="7" fill="var(--cyan)" />
      <rect x="36" y="46" width="168" height="166" rx="40" fill="#0e1524" stroke="var(--cyan)" strokeWidth="6" />
      <rect x="58" y="72" width="124" height="98" rx="26" fill="#060c17" stroke="rgba(56,225,255,0.28)" strokeWidth="3" />
      <rect x="86" y="103" width="20" height="36" rx="10" fill="var(--cyan)" />
      <rect x="134" y="103" width="20" height="36" rx="10" fill="var(--cyan)" />
      <path d="M104 150 q16 12 32 0" fill="none" stroke="var(--cyan)" strokeWidth="7" strokeLinecap="round" />
    </svg>
  );
}

const ITEMS: { key: NavKey; label: string; soon?: boolean }[] = [
  { key: 'home', label: 'Home' },
  { key: 'week', label: 'Week' },
  { key: 'messages', label: 'Messages' },
  { key: 'notes', label: 'Notes' },
  { key: 'room', label: 'Room' },
  { key: 'skins', label: 'Skins' },
  { key: 'learn', label: 'Puzzles' },
  { key: 'settings', label: 'Settings' },
];

export function SideNav({ active, onNavigate }: { active: NavKey; onNavigate: (k: NavKey) => void }) {
  return (
    <nav className="nav">
      <div className="brand">
        <OttoMark />
        <div>
          <div className="name">OTTO</div>
          <div className="tag">v0.1 · online</div>
        </div>
      </div>

      {ITEMS.filter((it) => it.key !== 'room' || lightsRoute !== 'none' || hasAlarm).map((it) => (
        <button
          key={it.key}
          className={`nav-item${active === it.key ? ' active' : ''}`}
          onClick={() => onNavigate(it.key)}
        >
          <Icon k={it.key} />
          {it.label}
          {it.soon && <span className="soon">SOON</span>}
        </button>
      ))}

      <div className="nav-spacer" />
      <div className="nav-status">
        <span className="dot" />
        {installation.web.projectId} · linked
      </div>
    </nav>
  );
}
