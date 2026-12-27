export type ContactMethod = 'chat' | 'facechat' | 'email';
export type ContactHandler = (method: ContactMethod) => void;

function Glyph({ method }: { method: ContactMethod }) {
  const p: Record<ContactMethod, string> = {
    chat: 'M4 5h16v10H9l-4 4V5z',
    facechat: 'M3 6h12v12H3z M15 10l6-3v10l-6-3z',
    email: 'M3 5h18v14H3z M3 6l9 7 9-7',
  };
  return (
    <svg className="cgi" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={p[method]} />
    </svg>
  );
}

/**
 * Kid-initiated outreach to parents through an email-backed message or Meet invitation.
 */
export function ContactBar({ onContact }: { onContact?: ContactHandler }) {
  return (
    <div className="contact">
      <button className="cbtn chat" onClick={() => onContact?.('chat')} aria-label="Chat" title="Chat">
        <Glyph method="chat" />
      </button>
      <button className="cbtn face" onClick={() => onContact?.('facechat')} aria-label="Meet invite" title="Meet invite">
        <Glyph method="facechat" />
      </button>
      <button className="cbtn email" onClick={() => onContact?.('email')} aria-label="Email" title="Email">
        <Glyph method="email" />
      </button>
    </div>
  );
}
