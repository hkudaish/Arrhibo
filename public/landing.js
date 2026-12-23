// hero iPhone: rotate through the occasion designs
(() => {
  const st = document.querySelector('.stage'); if (!st) return;
  const sl = [...st.querySelectorAll('.ps')], dots = [...st.querySelectorAll('.pdots button')]; let i = 0, t;
  const go = n => { i = (n + sl.length) % sl.length; sl.forEach((s, k) => s.classList.toggle('on', k === i)); dots.forEach((d, k) => d.classList.toggle('on', k === i)); };
  const play = () => { clearInterval(t); if (!matchMedia('(prefers-reduced-motion: reduce)').matches) t = setInterval(() => go(i + 1), 3000); };
  dots.forEach(d => d.onclick = () => { go(+d.dataset.go); play(); });
  st.onmouseenter = () => clearInterval(t); st.onmouseleave = play; play();
  // manual swipe (touch + mouse): drag left = next, drag right = previous
  const scr = st.querySelector('.screen'); let x0 = null, dx = 0;
  if (!scr) return;   // some pages show a stage without the phone screen
  scr.addEventListener('pointerdown', e => { x0 = e.clientX; dx = 0; clearInterval(t); scr.setPointerCapture(e.pointerId); sl[i].style.transition = 'none'; scr.classList.add('drag'); });
  scr.addEventListener('pointermove', e => { if (x0 === null) return; dx = e.clientX - x0; sl[i].style.transform = `translateX(${dx}px)`; sl[i].style.opacity = String(Math.max(.25, 1 - Math.abs(dx) / 260)); });
  const end = e => { if (x0 === null) return; const d = dx; x0 = null; scr.classList.remove('drag'); const c = sl[i]; c.style.transition = c.style.transform = c.style.opacity = ''; if (Math.abs(d) > 40) go(d < 0 ? i + 1 : i - 1); if (e.pointerType !== 'mouse') play(); };
  scr.addEventListener('pointerup', end); scr.addEventListener('pointercancel', end);
})();

// reviews carousel: arrows scroll one card; the track also swipes natively
(() => {
  const t = document.getElementById('rv'); if (!t) return;
  const step = () => (t.firstElementChild ? t.firstElementChild.getBoundingClientRect().width + 16 : 300);
  document.getElementById('rv-n').onclick = () => t.scrollBy({ left: -step(), behavior: 'smooth' });  // RTL: negative = next
  document.getElementById('rv-p').onclick = () => t.scrollBy({ left: step(), behavior: 'smooth' });
})();
