/**
 * A badge, drawn: a hexagon plate with the chapter's glyph and a level tab. Techy, not kiddy —
 * line work and glow in the chapter's accent. `earned={false}` draws it dim (still to win).
 */
export function BadgeMark({
  level,
  accent,
  earned = true,
  size = 120,
  glyph = 'bolt',
}: {
  level: number;
  accent: string;
  earned?: boolean;
  size?: number;
  glyph?: 'bolt' | 'eye';
}) {
  return (
    <svg
      className={`badge-mark${earned ? ' earned' : ''}`}
      width={size}
      height={size}
      viewBox="0 0 120 120"
      style={{ '--acc': accent } as React.CSSProperties}
      aria-hidden
    >
      <defs>
        <radialGradient id="bm-fill" cx="50%" cy="38%" r="70%">
          <stop offset="0%" stopColor="var(--acc)" stopOpacity={earned ? 0.32 : 0.08} />
          <stop offset="100%" stopColor="var(--acc)" stopOpacity="0.02" />
        </radialGradient>
      </defs>
      <polygon points="60,6 106,32 106,84 60,110 14,84 14,32" fill="url(#bm-fill)" stroke="var(--acc)" strokeWidth="3" strokeLinejoin="round" />
      <polygon points="60,16 97,37 97,79 60,100 23,79 23,37" fill="none" stroke="var(--acc)" strokeOpacity="0.35" strokeWidth="1.5" strokeLinejoin="round" />
      {glyph === 'eye' ? (
        /* the eye (Lie Detector) */
        <g fill="none" stroke="var(--acc)" strokeOpacity={earned ? 1 : 0.35} strokeWidth="5" strokeLinejoin="round">
          <path d="M28 58 Q60 26 92 58 Q60 90 28 58 Z" />
          <circle cx="60" cy="58" r="11" fill="var(--acc)" fillOpacity={earned ? 1 : 0.35} stroke="none" />
        </g>
      ) : (
        /* the bolt (Electrician) */
        <path d="M66 24 L42 64 H58 L52 92 L80 50 H63 Z" fill="var(--acc)" fillOpacity={earned ? 1 : 0.35} />
      )}
      {/* level tab */}
      <rect x="40" y="98" width="40" height="18" rx="5" fill="var(--panel)" stroke="var(--acc)" strokeWidth="2" />
      <text x="60" y="111" textAnchor="middle" fontFamily="var(--font-mono)" fontSize="11" fontWeight="700" fill="var(--acc)">
        LV {level}
      </text>
    </svg>
  );
}
