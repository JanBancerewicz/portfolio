import { useEffect, useRef, useState } from "react";
import { prefersReducedMotion } from "../../lib/motion";

/**
 * Section backdrop: a slowly drifting loss surface drawn as contour isolines.
 *
 * The brief is applied machine learning, so the atmosphere is the thing the
 * work is made of rather than decoration borrowed from elsewhere — and
 * deliberately not a particle constellation, which is the one background every
 * developer portfolio already has.
 *
 * Three rules keep it a backdrop rather than a distraction:
 *
 * - **It belongs to a section, not the viewport.** The field is laid out in the
 *   section's coordinates and scrolls with it. A fixed full-page canvas slides
 *   under moving text, which reads as a glitch rather than as depth.
 * - **It never reacts to the pointer.** Ambient motion that chases the cursor
 *   pulls attention to itself.
 * - **It is masked and very low contrast.** The field fades out at the section
 *   edges so sections blend, and the lines sit far below text contrast.
 *
 * ## Why a shader
 *
 * The first version ran marching squares on the CPU and spent its whole frame
 * budget on garbage collection. A fragment shader computes the surface per
 * pixel with no allocation, and `fract(f * density)` banded through `fwidth`
 * gives analytically antialiased isolines of constant screen width.
 *
 * ## What it costs, and how that is kept down
 *
 * Shader arithmetic was never the problem — seven `exp()` per pixel is
 * nothing. Fill rate and memory were: the canvas used to be as tall as its
 * section, so a phone re-shaded a 563×4290 buffer sixty times a second for a
 * band of which it could see a fifth, and a CSS mask then composited the whole
 * thing again. On older GPUs that height is also past the maximum drawing
 * buffer size, which silently clamps it.
 *
 * - **A window, not the section.** The canvas is 1.5–2 viewports tall and is
 *   moved within its section as the page scrolls; the shader still evaluates
 *   the field in whole-section coordinates, so what you see is identical. The
 *   canvas scrolls with the page on the compositor, so there is no lag while
 *   scrolling — it is only re-placed (and redrawn in the same frame) when the
 *   viewport nears its edge.
 * - **The edge fade is in the shader**, not a CSS `mask-image` over a huge
 *   layer.
 * - **30 fps.** The basins drift a fraction of a pixel per frame; sixty
 *   frames a second bought nothing visible.
 * - **Nothing runs off-screen.** The loop stops entirely when the section is
 *   out of view or the tab is hidden, and the WebGL context is only created
 *   when a section first approaches the viewport.
 * - **It backs off on weak hardware.** Software renderers and data-saver get a
 *   single static frame. Otherwise, if the page cannot hold its frame rate
 *   while the field animates, it drops resolution and rate, and if that is not
 *   enough it freezes into a static frame. `prefers-reduced-motion` always gets
 *   a static frame.
 */

const BASINS = 7;

/** Lines are analytically antialiased; above 1.5x buys nothing but fill. */
const MAX_DPR = 1.5;
/**
 * Upper bound on backing-store pixels per canvas. Sized so a retina laptop
 * still renders at the full 1.5x; only very large screens dip under it.
 */
const PIXEL_BUDGET = 5_000_000;
/**
 * Canvas height in viewports; the excess is scroll headroom, split evenly.
 * Touch flings run far ahead of the main thread, so they get more of it.
 */
function windowViewports() {
  return window.matchMedia?.("(pointer: coarse)").matches ? 2 : 1.5;
}
/** Section-relative height of the top and bottom fade (was the CSS mask). */
const EDGE_FADE = 0.18;

/**
 * Quality tiers, shared by every field on the page: once the device has shown
 * it cannot keep up, there is no point letting the next section find out again.
 */
type Tier = { dpr: number; fps: number; animate: boolean };
const TIERS: Tier[] = [
  { dpr: MAX_DPR, fps: 30, animate: true },
  { dpr: 1, fps: 20, animate: true },
  { dpr: 1, fps: 0, animate: false },
];
const STATIC_TIER = TIERS.length - 1;

let sharedTier = 0;
const tierListeners = new Set<() => void>();

function lowerTier(to = sharedTier + 1) {
  const next = Math.min(Math.max(to, sharedTier), STATIC_TIER);
  if (next === sharedTier) return;
  sharedTier = next;
  tierListeners.forEach((listener) => listener());
}

function prefersSavedData() {
  const connection = (navigator as Navigator & {
    connection?: { saveData?: boolean };
  }).connection;
  return Boolean(connection?.saveData);
}

/**
 * `fwidth` is core in GLSL ES 3.00 but an extension in 1.00 — and a WebGL2
 * context refuses to enable that extension for a 1.00 shader, so the two paths
 * need genuinely different sources rather than one source with a prologue.
 */
function vertexSource(es3: boolean) {
  return `${es3 ? "#version 300 es\n" : ""}
${es3 ? "in" : "attribute"} vec2 aPosition;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;
}

function fragmentSource(es3: boolean) {
  return `${
    es3 ? "#version 300 es\n" : "#extension GL_OES_standard_derivatives : enable\n"
  }
// High precision is only guaranteed in fragment shaders under GLSL ES 3.00.
// Plenty of mobile GPUs on the WebGL1 path reject it outright, and a shader
// that fails to compile leaves the canvas blank.
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
${es3 ? "out vec4 fragColor;" : "#define fragColor gl_FragColor"}

// Canvas size in device pixels.
uniform vec2 uResolution;
// Device pixels → section UV, and where this window starts inside the
// section (already in UV). Precomputed on the CPU so the shader only ever
// handles canvas-sized coordinates — at mediump, a raw section-space pixel
// offset of several thousand would lose whole pixels of precision.
uniform vec2 uScale;
uniform float uOffsetY;
uniform float uAspect;
uniform float uTime;
uniform vec3 uInk;
uniform float uIntensity;
uniform float uDensity;
uniform float uFade;
// amplitude, sigma, driftX, driftY
uniform vec4 uBasinShape[${BASINS}];
// freqX, freqY, phaseX, phaseY
uniform vec4 uBasinMotion[${BASINS}];

void main() {
  vec2 pixel = vec2(gl_FragCoord.x, uResolution.y - gl_FragCoord.y);
  vec2 uv = pixel * uScale + vec2(0.0, uOffsetY);

  float height = 0.0;
  for (int i = 0; i < ${BASINS}; i++) {
    vec4 shape = uBasinShape[i];
    vec4 motion = uBasinMotion[i];
    vec2 centre = vec2(
      0.5 + shape.z * sin(motion.x * uTime + motion.z),
      0.5 + shape.w * cos(motion.y * uTime + motion.w)
    );
    vec2 delta = (uv - centre) * vec2(uAspect, 1.0);
    height += shape.x * exp(-dot(delta, delta) / (2.0 * shape.y * shape.y));
  }

  // Isolines as bands of a sawtooth, widened to a constant screen width by the
  // local rate of change. This is what makes the lines crisp at every zoom.
  float banded = height * uDensity;
  float slope = fwidth(banded);
  float distance = abs(fract(banded - 0.5) - 0.5) / max(slope, 1e-5);
  float line = 1.0 - smoothstep(0.35, 1.15, distance);

  // Where the surface is steep the lines pack tighter than a pixel and would
  // alias into a solid patch. Fade them out instead.
  line *= 1.0 - smoothstep(0.45, 1.4, slope);

  // Section-edge fade, so neighbouring sections blend: a linear ramp over the
  // top and bottom of the section, exactly what the CSS mask used to draw.
  float edge = clamp(uv.y / uFade, 0.0, 1.0) * clamp((1.0 - uv.y) / uFade, 0.0, 1.0);

  // Premultiplied: the colour is scaled by its own alpha here rather than by
  // the compositor. See the context-attribute note in createContext.
  float alpha = line * edge * uIntensity;
  fragColor = vec4(uInk * alpha, alpha);
}
`;
}

/**
 * Basins are generated from a seed so each section gets a different surface
 * while sharing one visual language.
 */
function makeBasins(seed: number) {
  let state = seed * 9301 + 49297;
  const rand = () => {
    state = (state * 9301 + 49297) % 233280;
    return state / 233280;
  };

  const shape = new Float32Array(BASINS * 4);
  const motion = new Float32Array(BASINS * 4);

  for (let i = 0; i < BASINS; i += 1) {
    shape[i * 4 + 0] = (i % 3 === 2 ? 0.45 : -0.9) * (0.55 + rand() * 0.6);
    shape[i * 4 + 1] = 0.07 + rand() * 0.15;
    shape[i * 4 + 2] = 0.12 + rand() * 0.22;
    shape[i * 4 + 3] = 0.09 + rand() * 0.18;

    motion[i * 4 + 0] = 0.012 + rand() * 0.03;
    motion[i * 4 + 1] = 0.012 + rand() * 0.03;
    motion[i * 4 + 2] = rand() * 6.3;
    motion[i * 4 + 3] = rand() * 6.3;
  }

  return { shape, motion };
}

function compile(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    // Without this the backdrop just silently disappears, which is exactly how
    // a missing `fwidth` extension went unnoticed once already.
    if (import.meta.env.DEV) {
      console.warn("ContourField shader failed:", gl.getShaderInfoLog(shader));
    }
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|software|basic render/i;

function createContext(canvas: HTMLCanvasElement) {
  const base: WebGLContextAttributes = {
    alpha: true,
    /**
     * Premultiplied — the default, and the path every compositor is actually
     * exercised on. The unpremultiplied mode is correct per spec but has a bad
     * record on mobile compositors, and the failure is not subtle: a buffer
     * written as `vec4(ink, a)` but composited as premultiplied puts
     * full-strength ink on every pixel whatever its alpha, which is a white
     * wash over the section in dark mode and an invisible one in light mode.
     * Multiplying the colour by its own alpha in the shader reads the same
     * under either interpretation, so nothing rests on the flag being honoured.
     */
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: "low-power",
  };

  /**
   * Ask for hardware first. A browser that would fall back to a software
   * rasteriser refuses that request, and the retry without the flag is then
   * known to be slow — it still gets drawn, but only once.
   */
  const attempt = (caveat: boolean) => {
    const options = { ...base, failIfMajorPerformanceCaveat: caveat };
    const gl2 = canvas.getContext("webgl2", options);
    if (gl2) return { gl: gl2 as unknown as WebGLRenderingContext, es3: true };

    // WebGL1 needs the extension for `fwidth`, and without it the shader
    // cannot compile — so bail rather than draw noise.
    const gl1 = canvas.getContext("webgl", options) as WebGLRenderingContext | null;
    if (gl1 && gl1.getExtension("OES_standard_derivatives")) {
      return { gl: gl1, es3: false };
    }
    return null;
  };

  const fast = attempt(true);
  if (fast) {
    const renderer = String(fast.gl.getParameter(fast.gl.RENDERER) ?? "");
    return { ...fast, software: SOFTWARE_RENDERER.test(renderer) };
  }
  const slow = attempt(false);
  return slow ? { ...slow, software: true } : null;
}

type ContourFieldProps = {
  /** Changes the surface. Same seed always draws the same terrain. */
  seed?: number;
  /** Roughly how many isolines fall across the surface's range. */
  levels?: number;
  /** Peak line opacity. Keep it low — this sits behind body copy. */
  intensity?: number;
  className?: string;
};

export function ContourField({
  seed = 1,
  levels = 16,
  intensity = 0.07,
  className = "",
}: ContourFieldProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  /**
   * Phones drop WebGL contexts routinely — backgrounding the tab or memory
   * pressure is enough. Bumping the epoch on restore rebuilds the program and
   * buffers on the context the browser hands back.
   */
  const [epoch, setEpoch] = useState(0);
  /**
   * The context is created the first time the section comes within a viewport
   * of the screen, not at mount: four shader compiles on page load are main
   * thread work spent on sections nobody may scroll to.
   */
  const [near, setNear] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || near) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setNear(true);
      },
      { rootMargin: "100% 0px" },
    );
    observer.observe(host);
    return () => observer.disconnect();
  }, [near]);

  useEffect(() => {
    if (!near || !hostRef.current || !canvasRef.current) return;

    // Re-bound as non-null constants: the helpers below are hoisted function
    // declarations, which do not see the narrowing from the guard above.
    const host: HTMLDivElement = hostRef.current;
    const canvas: HTMLCanvasElement = canvasRef.current;

    const created = createContext(canvas);
    if (!created) return;
    const { gl, es3, software } = created;

    if (software || prefersSavedData()) lowerTier(STATIC_TIER);

    const vertex = compile(gl, gl.VERTEX_SHADER, vertexSource(es3));
    const fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentSource(es3));
    if (!vertex || !fragment) return;

    const program = gl.createProgram();
    if (!program) return;
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    gl.useProgram(program);

    // One oversized triangle covers the viewport with no clipped diagonal seam.
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]),
      gl.STATIC_DRAW,
    );
    const attribute = gl.getAttribLocation(program, "aPosition");
    gl.enableVertexAttribArray(attribute);
    gl.vertexAttribPointer(attribute, 2, gl.FLOAT, false, 0, 0);

    // No blending: the triangle covers every pixel and writes the final
    // premultiplied colour, which the page compositor then blends.
    gl.disable(gl.BLEND);

    const uniform = (name: string) => gl.getUniformLocation(program, name);
    const uResolution = uniform("uResolution");
    const uScale = uniform("uScale");
    const uOffsetY = uniform("uOffsetY");
    const uAspect = uniform("uAspect");
    const uTime = uniform("uTime");
    const uInk = uniform("uInk");

    const { shape, motion } = makeBasins(seed);
    gl.uniform4fv(uniform("uBasinShape"), shape);
    gl.uniform4fv(uniform("uBasinMotion"), motion);
    gl.uniform1f(uniform("uIntensity"), intensity);
    // `levels` counts lines across the surface's usable range, which sits
    // around 2.5 units for this basin mix.
    gl.uniform1f(uniform("uDensity"), levels / 2.5);
    gl.uniform1f(uniform("uFade"), EDGE_FADE);

    const reducedMotion = prefersReducedMotion();

    let frame = 0;
    let clock = 0;
    let lastTick = 0;
    let lastDraw = 0;
    let onScreen = false;
    let pageVisible = document.visibilityState === "visible";
    let disposed = false;

    /** Section size in CSS px, and the canvas window inside it. */
    let sectionWidth = 0;
    let sectionHeight = 0;
    let windowHeight = 0;
    let windowTop = -1;
    let dpr = 1;

    // Frame-pacing probe for the adaptive tiers.
    let probeFrames = 0;
    let probeTotal = 0;
    let badWindows = 0;
    let warmup = 0;

    const animating = () => TIERS[sharedTier].animate && !reducedMotion;

    function readInk() {
      const raw = getComputedStyle(document.documentElement)
        .getPropertyValue("--ink")
        .trim()
        .replace("#", "");
      if (raw.length !== 6) return;
      gl.uniform3f(
        uInk,
        parseInt(raw.slice(0, 2), 16) / 255,
        parseInt(raw.slice(2, 4), 16) / 255,
        parseInt(raw.slice(4, 6), 16) / 255,
      );
    }

    function draw() {
      if (!canvas.width || !canvas.height) return;
      gl.uniform1f(uTime, clock);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    /**
     * Move the window so the viewport sits in its middle. Returns whether it
     * moved; the caller redraws in the same frame so the new position and the
     * new pixels reach the screen together.
     */
    function place(force = false) {
      if (!sectionHeight) return false;
      const viewportTop = -host.getBoundingClientRect().top;
      const viewport = window.innerHeight;
      const slack = Math.max(0, windowHeight - viewport);

      const inside =
        viewportTop >= windowTop - 1 &&
        viewportTop + viewport <= windowTop + windowHeight + 1;
      // Re-centre once the viewport has used a good part of its headroom on
      // either side — early enough that a fast fling, which the compositor
      // scrolls ahead of this check, still lands on drawn pixels.
      const comfortable =
        viewportTop - windowTop >= slack * 0.3 &&
        windowTop + windowHeight - (viewportTop + viewport) >= slack * 0.3;
      if (!force && inside && comfortable) return false;

      // Near the section's own edges the clamp below decides; when the window
      // is already as close as it can get, `next === windowTop` ends it here.

      const centred = viewportTop - slack / 2;
      const next = Math.round(
        Math.min(Math.max(centred, 0), sectionHeight - windowHeight),
      );
      if (!force && next === windowTop) return false;

      windowTop = next;
      canvas.style.transform = `translate3d(0, ${windowTop}px, 0)`;
      gl.uniform1f(uOffsetY, windowTop / sectionHeight);
      return true;
    }

    function resize() {
      const rect = host.getBoundingClientRect();
      if (!rect.width || !rect.height) return;

      sectionWidth = rect.width;
      sectionHeight = rect.height;
      windowHeight = Math.min(
        sectionHeight,
        Math.ceil(window.innerHeight * windowViewports()),
      );

      const budget = Math.sqrt(PIXEL_BUDGET / (sectionWidth * windowHeight));
      dpr = Math.min(window.devicePixelRatio || 1, TIERS[sharedTier].dpr, budget);

      const width = Math.round(sectionWidth * dpr);
      const height = Math.round(windowHeight * dpr);

      canvas.style.height = `${windowHeight}px`;
      // Reallocating clears the buffer, so only do it when the size changed.
      // The uniforms are written unconditionally: a second mount onto an
      // already-sized canvas (StrictMode does exactly this) would otherwise
      // leave the new program's resolution at zero.
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      gl.viewport(0, 0, width, height);
      gl.uniform2f(uResolution, width, height);
      // Device pixels → section UV, using the pixel ratio actually rendered.
      gl.uniform2f(uScale, 1 / (sectionWidth * dpr), 1 / (sectionHeight * dpr));
      gl.uniform1f(uAspect, sectionWidth / sectionHeight);

      place(true);
      draw();
    }

    /** Sample how long page frames take while the field is animating. */
    function probe(delta: number) {
      if (warmup > 0) {
        warmup -= 1;
        return;
      }
      probeFrames += 1;
      probeTotal += delta;
      if (probeFrames < 90) return;

      const average = probeTotal / probeFrames;
      probeFrames = 0;
      probeTotal = 0;
      // Under ~22 fps for two windows in a row: this device is struggling.
      badWindows = average > 45 ? badWindows + 1 : 0;
      if (badWindows >= 2) {
        badWindows = 0;
        lowerTier();
      }
    }

    function step(now: number) {
      frame = 0;
      if (disposed || !onScreen || !pageVisible) return;

      const delta = now - lastTick;
      lastTick = now;
      const moved = place();

      if (animating()) {
        frame = requestAnimationFrame(step);
        // Clamped so a stalled frame cannot jump the surface by seconds.
        clock += Math.min(delta, 50) / 1000;
        probe(delta);
        const interval = 1000 / TIERS[sharedTier].fps - 2;
        if (moved || now - lastDraw >= interval) {
          lastDraw = now;
          draw();
        }
      } else if (moved) {
        draw();
      }
    }

    function start() {
      if (frame || !onScreen || !pageVisible) return;
      lastTick = performance.now();
      warmup = 20;
      frame = requestAnimationFrame(step);
    }

    function stop() {
      cancelAnimationFrame(frame);
      frame = 0;
    }

    // Scrolling only matters to a static field when the window must move; an
    // animating one already checks every frame.
    const onScroll = () => {
      if (!animating()) start();
    };

    readInk();
    resize();
    // Only now, with something actually drawn, is the canvas allowed to paint.
    canvas.style.visibility = "visible";

    const observer = new IntersectionObserver(
      ([entry]) => {
        onScreen = entry.isIntersecting;
        if (onScreen) start();
        else stop();
      },
      { rootMargin: "120px 0px" },
    );
    observer.observe(host);

    const sizeObserver = new ResizeObserver(() => resize());
    sizeObserver.observe(host);
    const onWindowResize = () => resize();
    window.addEventListener("resize", onWindowResize);
    window.addEventListener("scroll", onScroll, { passive: true });

    const onVisibility = () => {
      pageVisible = document.visibilityState === "visible";
      if (pageVisible) start();
      else stop();
    };
    document.addEventListener("visibilitychange", onVisibility);

    const onTier = () => resize();
    tierListeners.add(onTier);

    const themeWatcher = new MutationObserver(() => {
      readInk();
      draw();
    });
    themeWatcher.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    // `preventDefault` is what makes the loss recoverable at all; the restore
    // then re-runs this effect against the same canvas.
    const onContextLost = (event: Event) => {
      event.preventDefault();
      stop();
      // A canvas whose context is gone does not composite as transparent — it
      // paints its drawing buffer as an opaque white plate. Hide it until it
      // can draw again.
      canvas.style.visibility = "hidden";
    };
    const onContextRestored = () => setEpoch((value) => value + 1);
    canvas.addEventListener("webglcontextlost", onContextLost);
    canvas.addEventListener("webglcontextrestored", onContextRestored);

    return () => {
      disposed = true;
      stop();
      observer.disconnect();
      sizeObserver.disconnect();
      window.removeEventListener("resize", onWindowResize);
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("visibilitychange", onVisibility);
      tierListeners.delete(onTier);
      themeWatcher.disconnect();
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      gl.deleteProgram(program);
      gl.deleteShader(vertex);
      gl.deleteShader(fragment);
      gl.deleteBuffer(buffer);
      // Deliberately no `WEBGL_lose_context`: a canvas hands back the same
      // context object forever, so losing it here would leave a dead context
      // for the next mount — which StrictMode guarantees there will be.
    };
  }, [near, seed, levels, intensity, epoch]);

  return (
    <div
      ref={hostRef}
      aria-hidden="true"
      className={`contour-field pointer-events-none absolute inset-0 -z-10 overflow-hidden ${className}`}
    >
      {/*
        Hidden until the effect has a working context and a drawn frame. A
        canvas that never got one — no WebGL, a rejected shader, a context the
        phone dropped — paints as an opaque plate rather than as nothing, and
        over the dark theme that reads as a white hole in the page. Failing to
        an absent backdrop is the correct degradation; it is decoration.
      */}
      <canvas
        ref={canvasRef}
        className="absolute inset-x-0 top-0 block w-full"
        style={{ visibility: "hidden" }}
      />
    </div>
  );
}
