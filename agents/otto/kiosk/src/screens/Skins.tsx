import { allSkins, swatchOf, type Mood, type Skin } from '../lib/skins';

/**
 * Skins studio — Otto's personalization hook. A gallery of skins, each tile previewing Otto
 * wearing it (in the current day/night mood); tap to apply live (App re-themes the whole kiosk
 * and persists the choice). The "make your own" tile is a promise, not a button: email doesn't
 * reach the skin composer yet.
 */
export function Skins({ active, mood, onPick }: { active: string; mood: Mood; onPick: (id: string) => void }) {
  return (
    <div className="skins">
      <div className="learn-head">
        <h2>Skins</h2>
        <div className="learn-sub">Give Otto a whole new look</div>
      </div>
      <div className="skin-grid">
        {allSkins().map((s) => (
          <SkinTile key={s.id} skin={s} mood={mood} active={s.id === active} onApply={() => onPick(s.id)} />
        ))}
        <div className="skin-tile future" aria-disabled="true">
          <div className="skin-prev future-prev">
            <span className="future-plus">+</span>
          </div>
          <div className="skin-meta">
            <div className="skin-name">Make your own</div>
            <div className="skin-blurb">Email Otto a photo — he’ll build a skin from it</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function SkinTile({ skin, mood, active, onApply }: { skin: Skin; mood: Mood; active: boolean; onApply: () => void }) {
  const sw = swatchOf(skin, mood);
  return (
    <button className={`skin-tile${active ? ' active' : ''}`} onClick={onApply}>
      <div className="skin-prev" style={{ background: sw.bg }}>
        <MiniOtto panel={sw.panel} accent={sw.a1} />
        <div className="skin-dots">
          <i style={{ background: sw.a1 }} />
          <i style={{ background: sw.a2 }} />
          <i style={{ background: sw.a3 }} />
        </div>
      </div>
      <div className="skin-meta">
        <div className="skin-name">
          {skin.name}
          {active && <span className="skin-applied">✓ Applied</span>}
        </div>
        <div className="skin-blurb">{skin.blurb}</div>
      </div>
    </button>
  );
}

/** A tiny Otto face painted in a skin's colors, so each tile shows Otto wearing the skin. */
function MiniOtto({ panel, accent }: { panel: string; accent: string }) {
  return (
    <svg className="mini-otto" viewBox="0 0 120 120" fill="none">
      <line x1="60" y1="24" x2="60" y2="15" stroke={accent} strokeWidth="4" strokeLinecap="round" />
      <circle cx="60" cy="13" r="4.5" fill={accent} />
      <rect x="18" y="24" width="84" height="80" rx="20" fill={panel} stroke={accent} strokeWidth="3.5" />
      <rect x="42" y="52" width="11" height="22" rx="5.5" fill={accent} />
      <rect x="67" y="52" width="11" height="22" rx="5.5" fill={accent} />
      <path d="M50 86 q10 8 20 0" fill="none" stroke={accent} strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}
