'use strict';
// Timeout pop-up: plays the current map's smoke clips one after another (muted by default — comms come first).
(function () {
  let data = { map: 'Smokes', clips: [] };
  try { data = JSON.parse(new URLSearchParams(location.search).get('d') || '{}'); } catch (_) {}
  const clips = data.clips || [];
  let i = 0, muted = true, timer = null;
  const $ = (s) => document.querySelector(s);
  function play() {
    clearTimeout(timer);
    const c = clips[i]; if (!c) return;
    const q = new URLSearchParams({ autoplay: '1', mute: muted ? '1' : '0', rel: '0', modestbranding: '1', controls: '0', start: String(c.start || 0) });
    if (c.end) q.set('end', String(c.end));
    const f = document.createElement('iframe');
    f.src = `https://www.youtube-nocookie.com/embed/${c.id}?${q}`;
    f.allow = 'autoplay; encrypted-media';
    $('#frame').replaceChildren(f);
    $('#title').textContent = '';
    const b = document.createElement('b'); b.textContent = `${data.map} smokes`;
    $('#title').append(b, ` · ${i + 1}/${clips.length} · ${c.area && c.area !== 'Other' ? c.area + ' · ' : ''}${c.title}`);
    const secs = c.end ? c.end - (c.start || 0) : 45;
    timer = setTimeout(() => { i = (i + 1) % clips.length; play(); }, (secs + 2) * 1000);   // next smoke (loops)
  }
  $('#next').onclick = () => { i = (i + 1) % clips.length; play(); };
  $('#prev').onclick = () => { i = (i - 1 + clips.length) % clips.length; play(); };
  $('#snd').onclick = () => { muted = !muted; $('#snd').textContent = muted ? '🔇' : '🔊'; play(); };
  $('#x').onclick = () => window.close();
  play();
})();
