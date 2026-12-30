// Calm background animations behind the countdown. Parents pick one in the
// settings. Each one slowly shows how far the countdown is:
//
// - water:   the water level rises until the screen is full
// - flower:  a flower grows, gets leaves and opens up at the end
// - sky:     the sun travels across the sky while clouds drift by
// - night:   it gets dark, stars come out and the moon grows full
// - balloon: a hot air balloon floats up from the ground
// - race:    a 3D car race that ends at the finish line (see race.js)
//
// All but the race use soft, see-through colors so they work on every color
// theme and keep the numbers readable.

const Ambient = (() => {
  const canvas = document.getElementById("ambient");
  const ctx = canvas.getContext("2d");

  let W = innerWidth;
  let H = innerHeight;
  let sceneName = "none";
  let state = null;
  let rafId = null;
  let lastFrame = 0;

  // Progress of the countdown, 0 (start) to 1 (done).
  let progress = 0;
  let target = 0; // eased towards when not running
  let run = null; // { from, startedAt, seconds } while counting down

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = canvas.clientWidth || innerWidth;
    H = canvas.clientHeight || innerHeight;
    canvas.width = Math.floor(W * dpr);
    canvas.height = Math.floor(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resize();
  addEventListener("resize", resize);

  const rnd = (min, max) => Math.random() * (max - min) + min;
  const clamp01 = (v) => Math.min(1, Math.max(0, v));

  // ---- Scenes: init() returns the scene's state, draw() paints a frame ----

  const SCENES = {
    water: {
      init() {
        return { bubbles: Array.from({ length: 12 }, () => newBubble(true)) };
      },
      draw(s, t, dt, p) {
        // Surface goes from near the bottom to near the top.
        const surface = H * (0.9 - 0.8 * p);

        drawWave(surface - 10, t * 0.5, 0.009, 10, "rgba(255,255,255,0.13)");
        drawWave(surface, -t * 0.7, 0.013, 8, "rgba(255,255,255,0.2)");

        // Slow bubbles rising inside the water.
        for (const b of s.bubbles) {
          b.rise += b.speed * dt;
          if (b.rise > 1) Object.assign(b, newBubble(false));
          const depth = H - surface;
          const x = b.x * W + Math.sin(t * b.wobble + b.phase) * 8;
          const y = H - b.rise * depth;
          ctx.globalAlpha = 0.35 * (1 - b.rise * 0.6);
          ctx.strokeStyle = "#fff";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(x, y, b.size, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      },
    },

    flower: {
      init() {
        return {
          motes: Array.from({ length: 14 }, () => ({
            x: Math.random(),
            y: Math.random(),
            speed: rnd(0.008, 0.02),
            phase: rnd(0, Math.PI * 2),
            size: rnd(1.5, 3.5),
          })),
        };
      },
      draw(s, t, dt, p) {
        // Floating specks of light.
        ctx.fillStyle = "#fff";
        for (const m of s.motes) {
          m.y -= m.speed * dt;
          if (m.y < -0.05) Object.assign(m, { y: 1.05, x: Math.random() });
          ctx.globalAlpha = 0.25 + 0.2 * Math.sin(t + m.phase);
          ctx.beginPath();
          ctx.arc(
            m.x * W + Math.sin(t * 0.5 + m.phase) * 12,
            m.y * H,
            m.size,
            0,
            Math.PI * 2,
          );
          ctx.fill();
        }
        ctx.globalAlpha = 1;

        // Grassy hill.
        ctx.fillStyle = "rgba(130, 220, 150, 0.35)";
        ctx.beginPath();
        ctx.ellipse(W / 2, H * 1.02, W * 0.7, H * 0.12, 0, 0, Math.PI * 2);
        ctx.fill();

        // The stem grows during the first 80% of the countdown.
        const growth = clamp01(p / 0.8);
        const baseX = W / 2;
        const baseY = H * 0.93;
        const height = H * (0.06 + 0.56 * growth);
        const sway = Math.sin(t * 0.8) * 14 * (0.3 + growth);
        const tip = { x: baseX + sway, y: baseY - height };
        const ctrl = { x: baseX - sway * 0.4, y: baseY - height * 0.55 };
        const along = (f) => ({
          x: (1 - f) ** 2 * baseX + 2 * (1 - f) * f * ctrl.x + f * f * tip.x,
          y: (1 - f) ** 2 * baseY + 2 * (1 - f) * f * ctrl.y + f * f * tip.y,
        });

        // Leaves unfold once the stem has grown past them.
        [0.28, 0.46, 0.64].forEach((f, i) => {
          const size = clamp01((growth - f + 0.05) / 0.2);
          if (size <= 0) return;
          const at = along(f * 0.9);
          const side = i % 2 ? -1 : 1;
          ctx.save();
          ctx.translate(at.x, at.y);
          ctx.rotate(side * (0.9 + Math.sin(t + i) * 0.08));
          ctx.fillStyle = "rgba(40, 135, 70, 0.95)";
          ctx.beginPath();
          ctx.ellipse(0, -22 * size, 11 * size, 24 * size, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        });

        ctx.strokeStyle = "rgba(25, 110, 55, 0.95)";
        ctx.lineWidth = 7;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(baseX, baseY);
        ctx.quadraticCurveTo(ctrl.x, ctrl.y, tip.x, tip.y);
        ctx.stroke();

        // A bud that opens into a flower during the last 40%.
        const bloom = clamp01((p - 0.6) / 0.4);
        const petal = 8 + 34 * bloom;
        ctx.save();
        ctx.translate(tip.x, tip.y);
        ctx.rotate(t * 0.15);
        for (let i = 0; i < 6; i++) {
          ctx.rotate(Math.PI / 3);
          ctx.fillStyle =
            bloom > 0 ? "rgba(255, 255, 255, 0.92)" : "rgba(40, 135, 70, 0.95)";
          ctx.beginPath();
          ctx.ellipse(0, -petal * 0.6, petal * 0.38, petal * 0.62, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = "#ffd43b";
        ctx.beginPath();
        ctx.arc(0, 0, 6 + 9 * bloom, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      },
    },

    sky: {
      init() {
        return {
          clouds: Array.from({ length: 6 }, (_, i) => ({
            x: rnd(-0.2, 1.1),
            y: 0.08 + i * 0.1 + rnd(-0.03, 0.03),
            scale: rnd(0.6, 1.2),
            speed: rnd(0.006, 0.014),
          })),
        };
      },
      draw(s, t, dt, p) {
        // The sun travels in an arc from left to right.
        const sunX = W * (0.12 + 0.76 * p);
        const sunY = H * 0.8 - Math.sin(p * Math.PI) * H * 0.52;
        const glow = ctx.createRadialGradient(sunX, sunY, 10, sunX, sunY, 150);
        glow.addColorStop(0, "rgba(255, 244, 190, 0.55)");
        glow.addColorStop(1, "rgba(255, 244, 190, 0)");
        ctx.fillStyle = glow;
        ctx.fillRect(sunX - 150, sunY - 150, 300, 300);
        ctx.fillStyle = "rgba(255, 238, 160, 0.95)";
        ctx.beginPath();
        ctx.arc(sunX, sunY, 34 + Math.sin(t * 0.8) * 1.5, 0, Math.PI * 2);
        ctx.fill();

        // Clouds drift slowly to the right and wrap around.
        ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
        for (const c of s.clouds) {
          c.x += c.speed * dt;
          if (c.x > 1.3) c.x = -0.3;
          drawCloud(c.x * W, c.y * H, c.scale);
        }

        // Soft hills in front, where the sun rises and sets.
        ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
        ctx.beginPath();
        ctx.ellipse(W * 0.2, H * 1.0, W * 0.55, H * 0.16, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "rgba(255, 255, 255, 0.22)";
        ctx.beginPath();
        ctx.ellipse(W * 0.85, H * 1.02, W * 0.5, H * 0.13, 0, 0, Math.PI * 2);
        ctx.fill();
      },
    },

    night: {
      init() {
        const count = 60;
        return {
          stars: Array.from({ length: count }, (_, i) => ({
            x: Math.random(),
            y: rnd(0.02, 0.88),
            size: rnd(1.2, 3),
            speed: rnd(0.5, 1.1),
            phase: rnd(0, Math.PI * 2),
            // Comes out at this progress; a few are there from the start.
            from: (i / count) * 1.05 - 0.12,
          })),
        };
      },
      draw(s, t, dt, p) {
        // It slowly gets dark.
        ctx.fillStyle = `rgba(12, 14, 60, ${0.12 + 0.5 * p})`;
        ctx.fillRect(0, 0, W, H);

        ctx.fillStyle = "#fff";
        for (const star of s.stars) {
          const shown = clamp01((p - star.from) / 0.05);
          if (shown <= 0) continue;
          ctx.globalAlpha =
            shown * (0.65 + 0.25 * Math.sin(t * star.speed + star.phase));
          ctx.beginPath();
          ctx.arc(star.x * W, star.y * H, star.size, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;

        drawMoon(W * 0.8, H * 0.25, Math.min(W, H) * 0.1, 0.12 + 0.88 * p);

        ctx.fillStyle = "rgba(12, 14, 60, 0.25)";
        ctx.beginPath();
        ctx.ellipse(W * 0.25, H * 1.02, W * 0.6, H * 0.14, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(W * 0.85, H * 1.02, W * 0.5, H * 0.1, 0, 0, Math.PI * 2);
        ctx.fill();
      },
    },

    balloon: {
      init() {
        return {
          clouds: Array.from({ length: 5 }, (_, i) => ({
            x: rnd(-0.2, 1.1),
            y: 0.12 + i * 0.15 + rnd(-0.03, 0.03),
            scale: rnd(0.5, 1),
            speed: rnd(0.004, 0.01),
          })),
        };
      },
      draw(s, t, dt, p) {
        ctx.fillStyle = "rgba(255, 255, 255, 0.35)";
        for (const c of s.clouds) {
          c.x += c.speed * dt;
          if (c.x > 1.3) c.x = -0.3;
          drawCloud(c.x * W, c.y * H, c.scale);
        }

        ctx.fillStyle = "rgba(255, 255, 255, 0.2)";
        ctx.beginPath();
        ctx.ellipse(W * 0.2, H * 1.02, W * 0.6, H * 0.12, 0, 0, Math.PI * 2);
        ctx.fill();

        // Floats up beside the numbers, from the hill to just
        // below the buttons.
        const r = Math.min(W, H) * 0.1;
        const bottom = H * 0.92 - r * 2.3;
        const top = r + H * 0.12;
        drawBalloon(
          W * 0.17 + Math.sin(t * 0.4) * r * 0.2,
          bottom + (top - bottom) * p + Math.sin(t * 0.7) * 4,
          r,
          Math.sin(t * 0.5) * 0.04,
        );
      },
    },
  };

  // Drawn by race.js on its own canvas. It stays visible at the end, so the
  // car can celebrate too.
  SCENES.race = {
    staysVisible: true,
    init: () => (Race.show() ? {} : null),
    stop: () => Race.hide(),
    draw(s, t, dt, p) {
      const seconds = run ? run.seconds / (1 - run.from) : 1;
      Race.draw(t, dt, run ? p : 0, {
        running: Boolean(run),
        seconds,
        elapsed: run ? run.from * seconds + (t - run.startedAt / 1000) : 0,
      });
    },
  };

  function newBubble(anywhere) {
    return {
      x: Math.random(),
      rise: anywhere ? Math.random() : 0,
      speed: rnd(0.04, 0.09),
      size: rnd(3, 9),
      wobble: rnd(0.6, 1.4),
      phase: rnd(0, Math.PI * 2),
    };
  }

  // Fill from a wavy line at baseY down to the bottom of the screen.
  function drawWave(baseY, phase, k, amp, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, H);
    for (let x = 0; x <= W + 10; x += 10) {
      const y =
        baseY +
        Math.sin(x * k + phase) * amp +
        Math.sin(x * k * 0.47 - phase * 0.6) * amp * 0.6;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(W, H);
    ctx.closePath();
    ctx.fill();
  }

  function drawCloud(x, y, scale) {
    const puffs = [
      [0, 0, 28],
      [30, -12, 34],
      [62, 0, 26],
      [30, 8, 30],
    ];
    ctx.beginPath();
    for (const [dx, dy, r] of puffs) {
      ctx.moveTo(x + dx * scale + r * scale, y + dy * scale);
      ctx.arc(x + dx * scale, y + dy * scale, r * scale, 0, Math.PI * 2);
    }
    ctx.fill();
  }

  // Moon at (x, y). `lit` goes from 0 (new moon) to 1 (full moon).
  function drawMoon(x, y, r, lit) {
    const glow = ctx.createRadialGradient(x, y, r * 0.8, x, y, r * 2.4);
    glow.addColorStop(0, `rgba(255, 246, 205, ${0.4 * lit})`);
    glow.addColorStop(1, "rgba(255, 246, 205, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(x - r * 2.4, y - r * 2.4, r * 4.8, r * 4.8);

    ctx.fillStyle = "rgba(255, 255, 255, 0.12)";
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();

    // The right edge, then back along the curved edge of the shadow.
    ctx.fillStyle = "rgba(255, 246, 205, 0.95)";
    ctx.beginPath();
    ctx.arc(x, y, r, -Math.PI / 2, Math.PI / 2);
    ctx.ellipse(
      x,
      y,
      Math.abs(1 - 2 * lit) * r,
      r,
      0,
      Math.PI / 2,
      -Math.PI / 2,
      lit < 0.5,
    );
    ctx.fill();
  }

  // Hot air balloon with its center at (x, y) and radius r.
  function drawBalloon(x, y, r, tilt) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(tilt);

    // Ropes and basket.
    ctx.strokeStyle = "rgba(255, 255, 255, 0.8)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-r * 0.3, r * 1.2);
    ctx.lineTo(-r * 0.2, r * 1.75);
    ctx.moveTo(r * 0.3, r * 1.2);
    ctx.lineTo(r * 0.2, r * 1.75);
    ctx.stroke();
    ctx.fillStyle = "#b9773f";
    ctx.fillRect(-r * 0.25, r * 1.75, r * 0.5, r * 0.36);

    // Envelope: round on top, narrowing to the ropes, with stripes.
    const envelope = new Path2D();
    envelope.arc(0, 0, r, Math.PI, 0);
    envelope.bezierCurveTo(r, r * 0.6, r * 0.45, r * 0.9, r * 0.3, r * 1.25);
    envelope.lineTo(-r * 0.3, r * 1.25);
    envelope.bezierCurveTo(-r * 0.45, r * 0.9, -r, r * 0.6, -r, 0);
    ctx.fillStyle = "#fff8e1";
    ctx.fill(envelope);
    ctx.clip(envelope);
    ctx.fillStyle = "#ffc94d";
    for (const stripe of [-0.8, 0, 0.8]) {
      ctx.beginPath();
      ctx.ellipse(stripe * r, r * 0.1, r * 0.2, r * 1.3, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // ---- Loop ----

  function frame(now) {
    const dt = Math.min(0.1, (now - (lastFrame || now)) / 1000);
    lastFrame = now;

    if (run) {
      const elapsed = (now - run.startedAt) / 1000;
      progress = run.from + (1 - run.from) * clamp01(elapsed / run.seconds);
    } else {
      progress += (target - progress) * Math.min(1, dt * 2.5);
    }

    ctx.clearRect(0, 0, W, H);
    SCENES[sceneName].draw(state, now / 1000, dt, progress);
    rafId = requestAnimationFrame(frame);
  }

  // ---- Public API ----

  return {
    SCENE_NAMES: ["water", "flower", "sky", "night", "balloon", "race", "none"],

    // Show a scene by name, or "none" for no background animation.
    setScene(name) {
      SCENES[sceneName]?.stop?.();
      sceneName = SCENES[name] ? name : "none";
      if (rafId) cancelAnimationFrame(rafId);
      rafId = null;
      ctx.clearRect(0, 0, W, H);
      if (sceneName === "none") return;
      state = SCENES[sceneName].init();
      // The race needs WebGL2; show the sky on devices without it.
      if (!state) return this.setScene("sky");
      lastFrame = 0;
      rafId = requestAnimationFrame(frame);
    },

    // The countdown started: move smoothly from `from` to 1 in `seconds`.
    start(from, seconds) {
      run = { from, startedAt: performance.now(), seconds: Math.max(seconds, 0.001) };
    },

    // Stop following the countdown and ease to a fixed progress (0 = reset).
    setProgress(value) {
      run = null;
      target = clamp01(value);
    },

    // Fade out during a celebration, back in afterwards.
    setVisible(visible) {
      canvas.classList.toggle(
        "ambient-hidden",
        !visible && !SCENES[sceneName]?.staysVisible,
      );
    },
  };
})();
