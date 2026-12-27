import type { Message } from '../types';
import { deliveryLabel } from '../lib/composeMail';
import { parentName, tagStyle, whoLabel } from '../lib/parents';
import { CHANNEL_LABEL, fmtWhen } from '../lib/commsFormat';

/** One message bubble — who, body, when + channel tag. */
export function MessageRow({ m }: { m: Message }) {
  return (
    <div className={`msg ${m.who}`}>
      <span className={`who ${m.who}`} style={tagStyle(m.who)}>{whoLabel(m)}</span>
      <div>
        <div className="body">{m.body}</div>
        <div className="time">
          {fmtWhen(m.when)}
          {m.channel ? <span className="chtag">{CHANNEL_LABEL[m.channel]}</span> : null}
        </div>
        {m.who === 'you' && m.deliveryStatus && (
          <div className="time">
            {deliveryLabel(m.deliveryStatus)}
            {Object.entries(m.recipientStatuses ?? {}).map(([parent, status]) => (
              <span className="chtag" key={parent}>{parentName(parent)}: {status}</span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
