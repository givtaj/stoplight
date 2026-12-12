// The gate is ray-traced offline. Project the light paths and the moving packet
// onto the same plane in 2D so they also work on machines without WebGL.
(() => {
  const panel = document.querySelector('#demo');
  const canvas = panel.querySelector('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return; // The static wire, gate and text still show the request.
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const gate = panel.querySelector('.gate');
  const destination = panel.querySelector('.destination');
  const backdrop = document.createElement('canvas');
  const art = backdrop.getContext('2d');
  if (!art) return;
  panel.querySelector('.wire').hidden = true;
  let width, height, x, y, radius, length, tint, held;
  let frame, start, duration;

  function glow(c, px, py, size, color, strength) {
    const grad = c.createRadialGradient(px, py, 0, px, py, size);
    grad.addColorStop(0, 'rgba(' + color + ',' + strength + ')');
    grad.addColorStop(.28, 'rgba(' + color + ',' + strength * .28 + ')');
    grad.addColorStop(1, 'rgba(' + color + ',0)');
    c.fillStyle = grad;
    c.fillRect(px-size, py-size, size*2, size*2);
  }

  // A helical bundle narrows at the form and meets the left edge of the gate.
  // Perspective makes the near strands travel farther than the far strands.
  function path(t, strand) {
    const angle = strand * 2.4 + t * (strand % 3 + 2.5);
    const amplitude = Math.sin(Math.PI * t) * radius * (.08 + strand % 13 * .021);
    const depth = amplitude * Math.sin(angle);
    const scale = 1 / (1 + depth / (radius * 1.8));
    return [
      x - length + t * (length - radius * .75) + depth * .45,
      y + amplitude * Math.cos(angle) * scale
    ];
  }

  function paint() {
    const rect = canvas.getBoundingClientRect();
    const center = gate.getBoundingClientRect();
    const edge = destination.getBoundingClientRect();
    const ratio = Math.min(devicePixelRatio || 1, 2);
    width = rect.width;
    height = rect.height;
    x = width / 2;
    y = center.y + center.height / 2 - rect.y;
    radius = center.width * .5;
    length = edge.top > center.y + center.height / 2 ? width * .41 : edge.left - rect.x - x;
    held = panel.dataset.phase === 'held';
    tint = held ? '255,47,37' : '37,243,162';
    const w = Math.round(width * ratio);
    const h = Math.round(height * ratio);
    if (!w || !h) return;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = backdrop.width = w;
      canvas.height = backdrop.height = h;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    art.setTransform(ratio, 0, 0, ratio, 0, 0);
    art.clearRect(0, 0, width, height);
    art.globalCompositeOperation = 'lighter';
    let seed = 113;
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;

    // A soft fan of fine strands behind the source bends into the signal.
    art.save();
    const mist = art.createLinearGradient(0, 0, x, 0);
    mist.addColorStop(0, 'rgba(' + tint + ',.072)');
    mist.addColorStop(.52, 'rgba(' + tint + ',.023)');
    mist.addColorStop(1, 'rgba(' + tint + ',.08)');
    art.strokeStyle = mist;
    for (let i = 0; i < 100; i++) {
      const t = i / 100;
      const z = Math.sin(t * 7.5);
      const h = radius * (t + random()*.13);
      art.beginPath();
      art.moveTo(-2, y + h*1.52 - radius*.34);
      art.bezierCurveTo(x*.39, y - radius*z, x*.59, y + h*1.15, x, y - h*.68);
      art.lineWidth = random()*.86;
      art.stroke();
    }
    art.restore();

    // Depth cues around the signal. Fix the seed so particles stay put on resize.
    for (let i = 0; i < width * 1.3; i++) {
      const px = random() * width;
      const py = y + (random() - random()) * radius * 2.1;
      const size = random() ** 3 * 1.55 + .3;
      const opacity = random() * Math.max(0, 1 - Math.abs(y-py) / (radius*1.6));
      art.fillStyle = 'rgba(' + tint + ',' + opacity * .67 + ')';
      art.fillRect(px, py, size, size);
      if (size > 1.75) glow(art, px, py, 7, tint, opacity * .85);
    }

    // Concentric markings in the same inclined plane as the machined bezel.
    art.save();
    art.translate(x, y);
    art.transform(.84, .075, 0, .99, 0, 0);
    for (const r of [1.035, 1.075, 1.2, 1.32]) {
      art.beginPath();
      art.arc(0, 0, radius*r, 0, 2*Math.PI);
      art.strokeStyle = 'rgba(' + tint + ',' + (r > 1.1 ? .17 : .44) + ')';
      art.lineWidth = .75;
      art.stroke();
    }
    for (let i = 0; i < 180; i++) {
      art.rotate(Math.PI/90);
      art.fillStyle = 'rgba(' + tint + ',' + (i % 5 ? .3 : .78) + ')';
      art.fillRect(radius * 1.09, 0, radius * (i % 5 ? .027 : .07), .8);
    }
    art.restore();

    const reach = length - radius*.75;
    for (const side of [-1, 1]) {
      const waiting = side === 1 && held;
      art.save();
      art.translate(x, y);
      art.scale(-side, 1);
      const color = waiting ? '168,163,187' : tint;
      if (!waiting) {
        art.save();
        art.scale(1, .16);
        glow(art, -length+reach*.52, 0, reach*.9, tint, .58);
        art.restore();
        for (let i = 0; i < 50; i++) {
          art.beginPath();
          for (let j = 0; j <= 56; j++) {
            const [px, py] = path(j/56, i);
            art.lineTo(px-x, py-y);
          }
          art.lineWidth = i % 4 === 0 ? 1 : .65;
          art.strokeStyle = 'rgba(' + tint + ',' + (.12 + random()*.44) + ')';
          art.stroke();
        }
      }
      art.beginPath();
      art.moveTo(-length, 0);
      art.lineTo(-radius*.74, 0);
      if (waiting) art.setLineDash([5, 6]);
      art.strokeStyle = waiting ? '#bcbacd88' : '#ffe7d7';
      art.lineWidth = waiting ? 1.2 : 1.6;
      art.shadowColor = 'rgb(' + color + ')';
      art.shadowBlur = 7;
      art.stroke();
      glow(art, -length, 0, radius*.28, color, waiting ? .29 : .86);
      if (!waiting) glow(art, -radius*.86, 0, radius*.5, tint, .94);
      art.restore();
    }
    draw(performance.now());
  }

  function draw(now) {
    cancelAnimationFrame(frame);
    ctx.clearRect(0, 0, width, height);
    const t = reduced.matches || !duration ? 1 : Math.max(0, Math.min(1, (now-start)/duration));
    const px = x + radius*.8 + (length-radius*.8)*(.5-.5*Math.cos(t*Math.PI));
    ctx.save();
    if (!held && t < 1) {
      ctx.beginPath();
      ctx.rect(0, 0, px, height);
      ctx.clip();
    }
    ctx.drawImage(backdrop, 0, 0, width, height);
    ctx.restore();
    if (t >= 1) return;
    ctx.globalCompositeOperation = 'lighter';
    if (held) {
      // A short arrival animation settles to a still frame while waiting.
      for (let i = 0; i < 34; i++) {
        const [px, py] = path((i*.31 + t*(2+i%4))%1, i);
        glow(ctx, px, py, 6, tint, 1-t);
        ctx.fillStyle = 'rgba(255,230,200,' + (1-t) + ')';
        ctx.fillRect(px, py, 3.5, 1.4);
      }
    } else if (panel.dataset.phase === 'sending') {
      glow(ctx, px, y, radius*.55, tint, 1);
      glow(ctx, px, y, radius*.23, '195,255,225', 1);
      ctx.beginPath();
      ctx.arc(px, y, 5, 0, 2*Math.PI);
      ctx.fillStyle = 'white';
      ctx.fill();
      if (length - radius > 106) {
        const label = panel.dataset.version === 'edited' ? 'Edited' : 'Original';
        const cx = Math.max(x + radius + 38, Math.min(px, x + length - 40));
        ctx.globalCompositeOperation = 'source-over';
        ctx.font = '600 14px "Instrument Sans", sans-serif';
        ctx.fillStyle = '#b7ffdf';
        ctx.textAlign = 'center';
        ctx.fillText(label, cx, y - radius * .42);
      }
    }
    ctx.globalCompositeOperation = 'source-over';
    frame = requestAnimationFrame(draw);
  }

  function update(event) {
    start = performance.now();
    duration = event.detail || (panel.dataset.phase === 'held' ? 3200 : 0);
    if (panel.dataset.phase === 'received') draw(start);
    else paint();
  }

  panel.addEventListener('signal', update);
  reduced.addEventListener('change', paint);
  const observer = new ResizeObserver(paint);
  observer.observe(canvas);
  observer.observe(gate);
  update({});
})();
