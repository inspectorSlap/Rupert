import { esc }  from './utils.js';
import { ZONE } from './clock.js';

let _chatHistory = [];

const CONV_ID_KEY  = 'rupertpm_chat_conv_id';
const CONV_TS_KEY  = 'rupertpm_chat_conv_ts';
const CONV_IDLE_MS = 30 * 60 * 1000;
function getConversationId() {
  const now = Date.now();
  try {
    let id = localStorage.getItem(CONV_ID_KEY);
    const ts = parseInt(localStorage.getItem(CONV_TS_KEY) || '0', 10);
    if (!id || (now - ts) > CONV_IDLE_MS) {
      id = (self.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'c-' + now + '-' + Math.random().toString(36).slice(2, 10);
      localStorage.setItem(CONV_ID_KEY, id);
    }
    localStorage.setItem(CONV_TS_KEY, String(now));
    return id;
  } catch (_) { return 'c-' + now; }
}
function resetConversationId() {
  try { localStorage.removeItem(CONV_ID_KEY); localStorage.removeItem(CONV_TS_KEY); } catch (_) {  }
}

document.getElementById('chat-input').addEventListener('input', function () {
  this.style.height = 'auto';
  this.style.height = Math.min(this.scrollHeight, 120) + 'px';
});

document.getElementById('chat-input').addEventListener('keydown', function (e) {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendChatMessage();
  }
});

async function sendChatMessage() {
  const input   = document.getElementById('chat-input');
  const sendBtn = document.getElementById('chat-send-btn');
  const message = input.value.trim();
  if (!message || sendBtn.disabled) return;

  appendChatMessage('user', message);
  _chatHistory.push({ role: 'user', content: message });

  input.value = '';
  input.style.height = 'auto';
  sendBtn.disabled = true;
  sendBtn.textContent = '…';

  const typingId = showTypingIndicator();

  try {
    const chatFn = firebase.functions().httpsCallable('chatWithRupert', { timeout: 120000 });
    const result = await chatFn({
      message,
      history: _chatHistory.slice(-10, -1),
      sessionId: getConversationId(),
    });

    const reply = result.data.text || 'Sorry, I didn\'t get a response.';
    removeTypingIndicator(typingId);
    appendChatMessage('rupert', reply);
    _chatHistory.push({ role: 'assistant', content: reply });

  } catch (err) {
    removeTypingIndicator(typingId);
    appendChatMessage('rupert', `⚠️ Error: ${err.message || 'Something went wrong. Try again.'}`);
  } finally {
    sendBtn.disabled = false;
    sendBtn.textContent = 'Send';
    input.focus();
  }
}

function appendChatMessage(role, text) {
  const container = document.getElementById('chat-messages');
  const isUser = role === 'user';
  const now = new Date().toLocaleTimeString('en-US', { timeZone: ZONE, hour: 'numeric', minute: '2-digit' });

  const div = document.createElement('div');
  div.className = `chat-msg chat-msg--${isUser ? 'user' : 'rupert'}`;

  const bubble = document.createElement('div');
  bubble.className = 'chat-bubble';
  bubble.innerHTML = isUser ? esc(text).replace(/\n/g, '<br>') : renderMarkdown(text);

  const ts = document.createElement('div');
  ts.className = 'chat-timestamp';
  ts.textContent = now;

  const wrapper = document.createElement('div');
  wrapper.style.cssText = 'display:flex;flex-direction:column;max-width:75%';
  wrapper.appendChild(bubble);
  wrapper.appendChild(ts);

  div.appendChild(wrapper);
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
}

function showTypingIndicator() {
  const container = document.getElementById('chat-messages');
  const id = 'typing-' + Date.now();
  const div = document.createElement('div');
  div.className = 'chat-msg chat-msg--rupert chat-typing';
  div.id = id;
  div.innerHTML = `<div class="chat-bubble"><div class="chat-typing-dots"><span></span><span></span><span></span></div></div>`;
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
  return id;
}

function removeTypingIndicator(id) {
  const el = document.getElementById(id);
  if (el) el.remove();
}

function clearChat() {
  _chatHistory = [];
  resetConversationId();
  document.getElementById('chat-messages').innerHTML = `
    <div class="chat-msg chat-msg--rupert" id="chat-welcome">
      <div class="chat-bubble">
        <p style="margin:0 0 8px"><strong>Hey {{operator.name}} 👋</strong></p>
        <p style="margin:0 0 8px">New conversation started. What would you like to know?</p>
      </div>
    </div>`;
}

function renderMarkdown(text) {
  const URL_RE = /https?:\/\/[^\s<>"'\])`*\\]+/g;
  let html = '';
  let last = 0;
  let m;

  function _esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function _urlLabel(url) {
    if (/zoom\.us\//i.test(url))               return '🔗 Join Zoom';
    if (/google\.com\/calendar/i.test(url))    return '📅 View Event';
    if (/app\.clickup\.com/i.test(url))        return '📋 ClickUp Task';
    return url.length > 55 ? url.slice(0, 52) + '…' : url;
  }

  while ((m = URL_RE.exec(text)) !== null) {
    html += _esc(text.slice(last, m.index));
    const url     = m[0];
    const hrefUrl = url.replace(/&/g, '&amp;');
    html += `<a href="${hrefUrl}" target="_blank" rel="noopener" class="chat-link">${_esc(_urlLabel(url))}</a>`;
    last = m.index + url.length;
  }
  html += _esc(text.slice(last));

  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  html = html.replace(/`([^`]+)`/g, '<code style="background:var(--border);padding:1px 5px;border-radius:3px;font-family:monospace;font-size:0.85em">$1</code>');

  const lines  = html.split('\n');
  const result = [];
  let inList = false;
  let listType = '';

  for (let i = 0; i < lines.length; i++) {
    const line         = lines[i];
    const bulletMatch  = line.match(/^[\-\*•]\s+(.+)/);
    const numberedMatch = line.match(/^\d+\.\s+(.+)/);

    if (bulletMatch) {
      if (!inList || listType !== 'ul') { if (inList) result.push(`</${listType}>`); result.push('<ul>'); inList = true; listType = 'ul'; }
      result.push(`<li>${bulletMatch[1]}</li>`);
    } else if (numberedMatch) {
      if (!inList || listType !== 'ol') { if (inList) result.push(`</${listType}>`); result.push('<ol>'); inList = true; listType = 'ol'; }
      result.push(`<li>${numberedMatch[1]}</li>`);
    } else {
      if (inList) { result.push(`</${listType}>`); inList = false; listType = ''; }
      result.push(line.trim() === '' ? '<br>' : `<p>${line}</p>`);
    }
  }

  if (inList) result.push(`</${listType}>`);
  return result.join('');
}

window.sendChatMessage = sendChatMessage;
window.clearChat       = clearChat;
