import type { SkinGraphic } from '../lib/skins';

/**
 * The skin's background-graphic layer — a skin's composed graphics dropped into Otto's
 * dead-space slots, behind ALL functional UI (it sits at z-index:-1 inside the shell, so the
 * nav/tiles always paint on top). Each graphic recedes: an edge mask (per slot, in CSS) fades
 * it into the background and `intensity` dials its opacity, keeping the UI uncompromised.
 */
export function SkinFrame({ graphics }: { graphics?: SkinGraphic[] }) {
  if (!graphics || graphics.length === 0) return null;
  return (
    <div className="skinframe" aria-hidden="true">
      {graphics.map((g, i) => {
        const imgT: string[] = [];
        if (g.flip) imgT.push('scaleX(-1)'); // face the subject INTO the screen
        if (g.scale && g.scale !== 1) imgT.push(`scale(${g.scale})`);
        const nudged = Boolean(g.offsetX || g.offsetY);
        return (
          <div
            key={`${g.slot}-${i}`}
            className={`sg sg-${g.slot}`}
            style={{
              opacity: g.intensity ?? 0.5,
              transform: nudged ? `translate(${g.offsetX ?? 0}px, ${g.offsetY ?? 0}px)` : undefined,
            }}
          >
            <img src={g.src} alt="" style={{ transform: imgT.length ? imgT.join(' ') : undefined }} />
          </div>
        );
      })}
    </div>
  );
}
