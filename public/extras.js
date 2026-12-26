// Voice in/out and the Safe Table share button.
(() => {
  const bar = document.createElement('div');
  bar.style.cssText = 'display:flex;gap:8px;padding:6px 0;flex-wrap:wrap';
  const btn = (label, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'ghost'; b.textContent = label; b.onclick = () => fn(b); bar.appendChild(b); };
  document.querySelector('#form').before(bar);
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  // Speech only fills the box: the person presses Send, so a misheard "yes" can't order.
  if (SR) btn('🎤 Speak', () => { const r = new SR(); r.lang = 'en-IN'; r.onresult = (e) => { document.querySelector('#inp').value = e.results[0][0].transcript; }; r.start(); });
  let aloud = false;
  if (window.speechSynthesis) btn('🔈 Read replies: off', (b) => { aloud = !aloud; b.textContent = `🔈 Read replies: ${aloud ? 'on' : 'off'}`; if (!aloud) speechSynthesis.cancel(); });
  const original = window.send;
  window.send = async (t) => {
    await original(t);
    const last = [...document.querySelectorAll('.m.a')].pop();
    if (aloud && last) speechSynthesis.speak(new SpeechSynthesisUtterance(last.textContent));
  };
  btn('👥 Share table', async () => {
    const r = await fetch('/api/table', { method: 'POST', headers: { authorization: 'Bearer ' + token } });
    const d = await r.json();
    if (!r.ok) return sys(d.error.message);
    sys(`Send friends this link: ${location.origin}/table.html#${d.code}`);
  });
})();

// The tool trace is hidden by default. Turn it on for demos: the brief asks for visible tool calls.
(() => {
  const css = document.createElement('style');
  css.textContent = 'body:not(.show-tools) .trace, body:not(.show-tools) .stats { display:none !important; }';
  document.head.appendChild(css);
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'ghost'; b.textContent = '🔧 Show tool calls';
  b.onclick = () => { b.textContent = document.body.classList.toggle('show-tools') ? '🔧 Hide tool calls' : '🔧 Show tool calls'; };
  document.querySelector('#form').previousElementSibling.appendChild(b);
})();
