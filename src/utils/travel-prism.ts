// Tyndall 2.0 — GPU-Composited Edge-Fitted 3D Optical Photo Frame Rig for /travel/
// - Each photo sits inside its own aspect-fitted optical frame (`.photo-frame`)
// - Neighbor bitmaps are pre-decoded asynchronously via `img.decode()`
// - Click, keyboard, and release settlements run 100% on the GPU compositor thread via WAAPI
// - Pointer/touch drag & horizontal trackpad swipe scrub 1:1 via rAF-coalesced compositor transforms

interface FrameController {
  carousel: HTMLElement;
  step: (dir: 1 | -1) => void;
}

interface FaceEntry {
  frame: HTMLElement;
  img: HTMLImageElement | null;
  photoShade: HTMLElement;
  frameSheen: HTMLElement;
}

const controllers = new WeakMap<HTMLElement, FrameController>();
let globalKeyBound = false;
let globalSwapBound = false;

interface LightboxSession {
  slides: HTMLElement[];
  index: number;
  onIndexChange?: (idx: number) => void;
}

interface TravelLightboxApi {
  isOpen: () => boolean;
  open: (slides: HTMLElement[], index: number, onIndexChange?: (idx: number) => void) => void;
  close: () => void;
  step: (dir: 1 | -1) => void;
}

let travelLightbox: TravelLightboxApi | null = null;

function pickBestSrcFromSlide(slide: HTMLElement): { src: string; alt: string; heicSrc?: string } {
  const img = slide.querySelector<HTMLImageElement>("img");
  const heicSource = slide.querySelector<HTMLSourceElement>('picture[data-hdr-picture] source[type="image/heic"]');
  const alt = img?.getAttribute("alt") || "Photo preview";
  const heicSrc = heicSource?.getAttribute("srcset") || undefined;

  if (!img) return { src: "", alt, heicSrc };

  // Prefer largest width candidate in srcset for Astro-optimized images; fallback to currentSrc/src
  const srcset = img.getAttribute("srcset");
  if (srcset) {
    let bestUrl = "";
    let bestWidth = -1;
    for (const part of srcset.split(",")) {
      const tokens = part.trim().split(/\s+/);
      if (tokens.length === 0 || !tokens[0]) continue;
      const wMatch = tokens[1]?.match(/^(\d+)w$/);
      const w = wMatch ? Number(wMatch[1]) : 0;
      if (w >= bestWidth) {
        bestWidth = w;
        bestUrl = tokens[0];
      }
    }
    if (bestUrl) return { src: bestUrl, alt, heicSrc };
  }

  return { src: img.currentSrc || img.getAttribute("src") || "", alt, heicSrc };
}

function ensureTravelLightbox(): TravelLightboxApi {
  if (travelLightbox && document.getElementById("travel-lightbox")) {
    return travelLightbox;
  }

  let root = document.getElementById("travel-lightbox");
  if (!root) {
    const isEn = document.documentElement.lang === "en";
    const lbLabels = isEn
      ? { dialog: "Photo lightbox", close: "Close lightbox", prev: "Previous photo", next: "Next photo" }
      : { dialog: "图片放大预览", close: "关闭预览", prev: "上一张照片", next: "下一张照片" };
    root = document.createElement("div");
    root.id = "travel-lightbox";
    root.className = "travel-lightbox";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", lbLabels.dialog);
    root.innerHTML = `
      <button class="travel-lightbox-close" type="button" aria-label="${lbLabels.close}">&times;</button>
      <button class="travel-lightbox-nav prev" type="button" aria-label="${lbLabels.prev}">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="15 18 9 12 15 6" />
        </svg>
      </button>
      <div class="travel-lightbox-stage">
        <div class="travel-lightbox-media" data-lb-media></div>
      </div>
      <button class="travel-lightbox-nav next" type="button" aria-label="${lbLabels.next}">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="9 18 15 12 9 6" />
        </svg>
      </button>
      <div class="travel-lightbox-caption" data-lb-caption aria-live="polite"></div>
    `;
    document.body.appendChild(root);
  }

  const rootEl = root;
  const mediaHost = rootEl.querySelector<HTMLElement>("[data-lb-media]")!;
  const captionEl = rootEl.querySelector<HTMLElement>("[data-lb-caption]")!;
  const closeBtn = rootEl.querySelector<HTMLButtonElement>(".travel-lightbox-close")!;
  const prevBtn = rootEl.querySelector<HTMLButtonElement>(".travel-lightbox-nav.prev")!;
  const nextBtn = rootEl.querySelector<HTMLButtonElement>(".travel-lightbox-nav.next")!;

  let session: LightboxSession | null = null;
  let lastFocused: HTMLElement | null = null;
  let openedAt = 0;

  const renderCurrent = () => {
    if (!session) return;
    const { slides, index } = session;
    const slide = slides[index];
    if (!slide) return;

    const { src, alt, heicSrc } = pickBestSrcFromSlide(slide);
    if (!src) return;

    const img = document.createElement("img");
    img.className = "travel-lightbox-img";
    img.src = src;
    img.alt = alt;
    img.decoding = "async";

    if (heicSrc) {
      const pic = document.createElement("picture");
      const source = document.createElement("source");
      source.srcset = heicSrc;
      source.type = "image/heic";
      source.media = "(dynamic-range: high)";
      pic.appendChild(source);
      pic.appendChild(img);
      img.addEventListener("error", () => source.remove(), { once: true });
      mediaHost.replaceChildren(pic);
    } else {
      mediaHost.replaceChildren(img);
    }

    const sourceExif = slide.querySelector<HTMLElement>(".exif");
    const modelHtml = sourceExif?.querySelector(".exif-model")?.outerHTML || "";
    const paramsHtml = sourceExif?.querySelector(".exif-params")?.outerHTML || "";

    if (modelHtml || paramsHtml) {
      captionEl.innerHTML = `
        <div>${modelHtml}</div>
        <div class="travel-lightbox-caption-right">${paramsHtml}</div>
      `;
    } else {
      captionEl.innerHTML = "";
    }

    const multi = slides.length > 1;
    prevBtn.hidden = !multi;
    nextBtn.hidden = !multi;
  };

  const isOpen = () => rootEl.classList.contains("active");

  const close = () => {
    if (!isOpen()) return;
    rootEl.classList.remove("active");
    session = null;
    mediaHost.replaceChildren();
    lastFocused?.focus?.();
    lastFocused = null;
  };

  const step = (dir: 1 | -1) => {
    if (!session || session.slides.length <= 1) return;
    session.index = (session.index + dir + session.slides.length) % session.slides.length;
    renderCurrent();
    session.onIndexChange?.(session.index);
  };

  const open = (slides: HTMLElement[], index: number, onIndexChange?: (idx: number) => void) => {
    if (slides.length === 0) return;
    lastFocused = document.activeElement as HTMLElement | null;
    session = {
      slides,
      index: ((index % slides.length) + slides.length) % slides.length,
      onIndexChange,
    };
    openedAt = performance.now();
    renderCurrent();
    rootEl.classList.add("active");
    closeBtn.focus();
  };

  closeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    close();
  });

  prevBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    step(-1);
  });

  nextBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    step(1);
  });

  rootEl.addEventListener("click", (e) => {
    if (performance.now() - openedAt < 250) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (target === rootEl || target.classList.contains("travel-lightbox-stage")) {
      close();
    }
  });

  // Touch horizontal swipe inside lightbox
  let lbStartX = 0;
  let lbStartY = 0;
  let lbTracking = false;
  rootEl.addEventListener(
    "pointerdown",
    (e: PointerEvent) => {
      if (e.pointerType === "mouse") return;
      if ((e.target as HTMLElement | null)?.closest("button")) return;
      lbTracking = true;
      lbStartX = e.clientX;
      lbStartY = e.clientY;
    },
    { passive: true },
  );
  rootEl.addEventListener(
    "pointerup",
    (e: PointerEvent) => {
      if (!lbTracking) return;
      lbTracking = false;
      const dx = e.clientX - lbStartX;
      const dy = e.clientY - lbStartY;
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        step(dx < 0 ? 1 : -1);
      }
    },
    { passive: true },
  );
  rootEl.addEventListener("pointercancel", () => {
    lbTracking = false;
  });

  travelLightbox = { isOpen, open, close, step };
  return travelLightbox;
}

function isMobileViewport(): boolean {
  return window.matchMedia("(max-width: 960px)").matches;
}

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function dispatchFieldPulse(dir: number) {
  window.dispatchEvent(
    new CustomEvent("tyndall:pulse", {
      detail: { dir, strength: 0.65 },
    }),
  );
}

function buildPhotoFrameEntry(
  slide: HTMLElement,
  onNaturalAspect?: (ar: number) => void,
): FaceEntry | null {
  const sourcePhoto = slide.querySelector<HTMLElement>(".photo");
  if (!sourcePhoto) return null;

  const frame = document.createElement("div");
  frame.className = "photo-frame";
  frame.setAttribute("data-photo-frame", "");

  const photoClone = sourcePhoto.cloneNode(true) as HTMLElement;
  photoClone.querySelectorAll(".prism-sheen, .photo-shade").forEach((el) => el.remove());

  const photoShade = document.createElement("span");
  photoShade.className = "photo-shade";
  photoShade.setAttribute("data-photo-shade", "");
  photoShade.setAttribute("aria-hidden", "true");
  photoClone.appendChild(photoShade);

  const img = photoClone.querySelector<HTMLImageElement>("img");
  if (img) {
    img.loading = "eager";
    img.decoding = "async";
    img.draggable = false;

    const reportAspect = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0 && onNaturalAspect) {
        onNaturalAspect(img.naturalWidth / img.naturalHeight);
      }
    };

    if (photoClone.hasAttribute("data-hdr-picture")) {
      const usePreview = () => photoClone.querySelector("source")?.remove();
      img.addEventListener("error", usePreview, { once: true });
      if (img.complete && img.naturalWidth === 0) usePreview();
    }

    if (img.complete && img.naturalWidth > 0) {
      reportAspect();
    } else {
      img.addEventListener("load", reportAspect, { once: true });
    }
  }

  const frameSheen = document.createElement("span");
  frameSheen.className = "frame-sheen";
  frameSheen.setAttribute("data-frame-sheen", "");
  frameSheen.setAttribute("aria-hidden", "true");

  frame.appendChild(photoClone);
  frame.appendChild(frameSheen);
  return { frame, img, photoShade, frameSheen };
}

function setupCarousel(carousel: HTMLElement) {
  if (controllers.has(carousel)) return;

  const cubeViewport = carousel.querySelector<HTMLElement>("[data-cube-viewport]");
  const rig = carousel.querySelector<HTMLElement>("[data-cube-rig]");
  const currentFace = carousel.querySelector<HTMLElement>("[data-cube-current]");
  const nextFace = carousel.querySelector<HTMLElement>("[data-cube-next]");
  const currentSlot = currentFace?.querySelector<HTMLElement>("[data-cube-slot]") || null;
  const nextSlot = nextFace?.querySelector<HTMLElement>("[data-cube-slot]") || null;
  const prevBtn = carousel.querySelector<HTMLElement>(".nav.prev");
  const nextBtn = carousel.querySelector<HTMLElement>(".nav.next");
  const exifBar = carousel.querySelector<HTMLElement>("[data-prism-exif]");
  const slides = Array.from(carousel.querySelectorAll<HTMLElement>("[data-slide]"));

  if (!cubeViewport || !rig || !currentFace || !nextFace || !currentSlot || !nextSlot || slides.length === 0) {
    return;
  }

  if (slides.length > 1) {
    cubeViewport.setAttribute("data-interactive", "true");
  }

  const grid = carousel.closest<HTMLElement>(".grid");
  const frameTarget = grid || carousel;
  const metaEl = grid?.querySelector<HTMLElement>(".meta") || null;

  // HEIC fallback safety on canonical slides
  carousel.querySelectorAll<HTMLImageElement>("[data-hdr-picture] img").forEach((img) => {
    const usePreview = () => img.closest("picture")?.querySelector("source")?.remove();
    img.addEventListener("error", usePreview, { once: true });
    if (img.complete && img.naturalWidth === 0) usePreview();
  });

  const aspectRatios: number[] = slides.map((slide) => {
    const ar = parseFloat(slide.dataset.aspect || "");
    return Number.isFinite(ar) && ar > 0.1 ? ar : 1.5;
  });

  const faceCache = new Map<number, FaceEntry>();
  const decodedIdx = new Set<number>();

  // Cached stage metrics — updated ONLY on init / ResizeObserver (ZERO layout reads during interaction!)
  let cachedStageW = isMobileViewport() ? 300 : 500;
  let cachedStageH = isMobileViewport() ? 340 : 480;
  let cachedPad = isMobileViewport() ? 9 : 12;

  const measureStageMetrics = () => {
    const w = cubeViewport.clientWidth;
    const h = cubeViewport.clientHeight;
    if (w > 0 && h > 0) {
      cachedStageW = w;
      cachedStageH = h;
    }
    const rawPad = parseFloat(getComputedStyle(carousel).getPropertyValue("--frame-pad"));
    cachedPad = Number.isFinite(rawPad) && rawPad >= 0 ? rawPad : isMobileViewport() ? 9 : 12;
  };

  let activeIdx = 0;
  let turnDir: 1 | -1 | null = null;
  let turnToIdx: number | null = null;
  let turnProgress = 0;
  let turnZA = 240;
  let turnZB = 240;
  let curEntry: FaceEntry | null = null;
  let nxtEntry: FaceEntry | null = null;

  // Active GPU-composited WAAPI animations
  let rigAnim: Animation | null = null;
  let curShadeAnim: Animation | null = null;
  let nxtShadeAnim: Animation | null = null;
  let curSheenAnim: Animation | null = null;
  let nxtSheenAnim: Animation | null = null;
  let animTarget: 0 | 1 | null = null;
  let animStartP = 0;
  let animDuration = 0;
  let exifAnim: Animation | null = null;
  let metaAnim: Animation | null = null;

  // Single-rAF coalescing for drag / wheel scrubbing
  let scrubRafId: number | null = null;
  let pendingScrubDir: 1 | -1 | null = null;
  let pendingScrubP = 0;

  const computeFrameBox = (idx: number): { w: number; h: number } => {
    const pad = cachedPad;
    const maxImgW = Math.max(80, cachedStageW - pad * 2);
    const maxImgH = Math.max(80, cachedStageH - pad * 2);
    const ar = aspectRatios[idx] || 1.5;

    let imgW: number;
    let imgH: number;
    if (maxImgW / maxImgH > ar) {
      imgH = maxImgH;
      imgW = imgH * ar;
    } else {
      imgW = maxImgW;
      imgH = imgW / ar;
    }

    return {
      w: Math.round(imgW + pad * 2),
      h: Math.round(imgH + pad * 2),
    };
  };

  const applyFrameBox = (entry: FaceEntry, idx: number): { w: number; h: number } => {
    const box = computeFrameBox(idx);
    const wStr = `${box.w}px`;
    const hStr = `${box.h}px`;
    if (entry.frame.style.width !== wStr) entry.frame.style.width = wStr;
    if (entry.frame.style.height !== hStr) entry.frame.style.height = hStr;
    return box;
  };

  const getFaceEntry = (idx: number): FaceEntry | null => {
    let entry = faceCache.get(idx);
    if (!entry) {
      const built = buildPhotoFrameEntry(slides[idx], (naturalAr) => {
        if (!Number.isFinite(naturalAr) || naturalAr <= 0.1) return;
        if (Math.abs(naturalAr - aspectRatios[idx]) > 0.015) {
          aspectRatios[idx] = naturalAr;
          const cached = faceCache.get(idx);
          if (cached && turnDir === null && rigAnim === null) {
            applyFrameBox(cached, idx);
          }
        }
      });
      if (!built) return null;
      faceCache.set(idx, built);
      entry = built;
    }
    return entry;
  };

  // Pre-build & asynchronously GPU-decode adjacent photos so rotation starts with ZERO main-thread decode stall
  const warmIndex = (idx: number) => {
    const safeIdx = ((idx % slides.length) + slides.length) % slides.length;
    if (decodedIdx.has(safeIdx)) return;
    decodedIdx.add(safeIdx);
    const entry = getFaceEntry(safeIdx);
    const img = entry?.img;
    if (!img) return;
    if (typeof img.decode === "function") {
      img.decode().catch(() => {});
    }
  };

  const warmNeighbors = (centerIdx: number) => {
    if (slides.length <= 1) return;
    warmIndex(centerIdx);
    warmIndex(centerIdx + 1);
    warmIndex(centerIdx - 1);
    if (slides.length > 2) warmIndex(centerIdx + 2);
  };

  const cancelScrubRaf = () => {
    if (scrubRafId !== null) {
      cancelAnimationFrame(scrubRafId);
      scrubRafId = null;
    }
    pendingScrubDir = null;
  };

  const cancelWaapi = () => {
    rigAnim?.cancel();
    rigAnim = null;
    curShadeAnim?.cancel();
    curShadeAnim = null;
    nxtShadeAnim?.cancel();
    nxtShadeAnim = null;
    curSheenAnim?.cancel();
    curSheenAnim = null;
    nxtSheenAnim?.cancel();
    nxtSheenAnim = null;
    animTarget = null;
  };

  const mountIntoSlot = (slot: HTMLElement, idx: number): { entry: FaceEntry | null; box: { w: number; h: number } } => {
    const entry = getFaceEntry(idx);
    if (!entry) return { entry: null, box: { w: 320, h: 320 } };
    const box = applyFrameBox(entry, idx);
    if (entry.frame.parentElement !== slot) {
      slot.replaceChildren(entry.frame);
    }
    entry.photoShade.style.opacity = "0";
    entry.frameSheen.style.opacity = "0";
    return { entry, box };
  };

  const computeRigTransform = (dir: 1 | -1, p: number): string => {
    const angle = -90 * dir * p;
    const baseZ = -(turnZA * (1 - p) + turnZB * p);
    const zPull = Math.max(turnZA, turnZB) * 0.24 * Math.sin(p * Math.PI);
    return `translateZ(${(baseZ - zPull).toFixed(2)}px) rotateY(${angle.toFixed(3)}deg)`;
  };

  const resetRigStatic = () => {
    cancelScrubRaf();
    cancelWaapi();
    turnDir = null;
    turnToIdx = null;
    turnProgress = 0;

    cubeViewport.classList.remove("is-dragging");
    const mounted = mountIntoSlot(currentSlot, activeIdx);
    curEntry = mounted.entry;
    nxtEntry = null;

    rig.style.transform = "translateZ(0px) rotateY(0deg)";
    currentFace.style.transform = "rotateY(0deg) translateZ(0px)";
    nextFace.style.visibility = "hidden";
    nextFace.setAttribute("aria-hidden", "true");
  };

  const commitTurnImmediate = () => {
    if (turnToIdx !== null) {
      activeIdx = turnToIdx;
    }
    resetRigStatic();
  };

  // Position current (0deg) and incoming (±90deg) edge-fitted frames along their exact
  // 90° cuboid hinge (`zA = nextW/2 + gap`, `zB = curW/2 + gap`) with zero layout reads.
  const prepareTurn = (dir: 1 | -1) => {
    const toIdx = (activeIdx + dir + slides.length) % slides.length;
    if (turnDir === dir && turnToIdx === toIdx) return;

    turnDir = dir;
    turnToIdx = toIdx;

    const cur = mountIntoSlot(currentSlot, activeIdx);
    const nxt = mountIntoSlot(nextSlot, toIdx);
    curEntry = cur.entry;
    nxtEntry = nxt.entry;

    const edgeGap = cachedPad <= 9 ? 8 : 10;
    turnZA = nxt.box.w * 0.5 + edgeGap;
    turnZB = cur.box.w * 0.5 + edgeGap;

    currentFace.style.transform = `rotateY(0deg) translateZ(${turnZA.toFixed(2)}px)`;
    nextFace.style.transform = `rotateY(${dir * 90}deg) translateZ(${turnZB.toFixed(2)}px)`;
  };

  const applyScrubState = (dir: 1 | -1, rawProgress: number) => {
    prepareTurn(dir);
    const p = clamp(rawProgress, 0, 1);
    turnProgress = p;

    if (p > 0.001) {
      if (nextFace.style.visibility !== "visible") {
        nextFace.style.visibility = "visible";
        nextFace.setAttribute("aria-hidden", "false");
      }
    } else if (nextFace.style.visibility !== "hidden") {
      nextFace.style.visibility = "hidden";
      nextFace.setAttribute("aria-hidden", "true");
    }

    rig.style.transform = computeRigTransform(dir, p);

    const sheenWave = Math.sin(p * Math.PI);
    if (curEntry) {
      curEntry.photoShade.style.opacity = (0.34 * p).toFixed(3);
      curEntry.frameSheen.style.opacity = (0.68 * sheenWave).toFixed(3);
    }
    if (nxtEntry) {
      nxtEntry.photoShade.style.opacity = (0.34 * (1 - p)).toFixed(3);
      nxtEntry.frameSheen.style.opacity = (0.8 * sheenWave).toFixed(3);
    }
  };

  const scheduleScrub = (dir: 1 | -1, progress: number) => {
    pendingScrubDir = dir;
    pendingScrubP = progress;
    if (scrubRafId === null) {
      scrubRafId = requestAnimationFrame(() => {
        scrubRafId = null;
        if (pendingScrubDir !== null) {
          const d = pendingScrubDir;
          const p = pendingScrubP;
          pendingScrubDir = null;
          applyScrubState(d, p);
        }
      });
    }
  };

  const renderExifBar = (idx: number, dir: number, animate: boolean) => {
    if (!exifBar) return;
    const slide = slides[idx];
    const sourceExif = slide?.querySelector<HTMLElement>(".exif");
    const modelHtml = sourceExif?.querySelector(".exif-model")?.outerHTML || "";
    const paramsHtml = sourceExif?.querySelector(".exif-params")?.outerHTML || "";

    if (!modelHtml && !paramsHtml) {
      exifBar.innerHTML = "";
      return;
    }

    exifBar.innerHTML = `
      <div class="prism-exif-inner">
        <div class="prism-exif-left">${modelHtml}</div>
        <div class="prism-exif-right">${paramsHtml}</div>
      </div>
    `;

    const inner = exifBar.querySelector<HTMLElement>(".prism-exif-inner");
    if (animate && inner && !prefersReducedMotion()) {
      exifAnim?.cancel();
      exifAnim = inner.animate(
        [
          { transform: `translate3d(${dir * 16}px, 0, 0)`, opacity: 0.18 },
          { transform: "translate3d(0, 0, 0)", opacity: 1 },
        ],
        {
          duration: 400,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          fill: "none",
        },
      );
    }
  };

  const triggerMetaFeedback = (toIdx: number, dir: 1 | -1) => {
    // Schedule EXIF DOM update & wave pulse on the next micro-frame so Frame 0 of the GPU rotation never stalls
    requestAnimationFrame(() => {
      renderExifBar(toIdx, dir, true);
      if (metaEl && !prefersReducedMotion()) {
        metaAnim?.cancel();
        metaAnim = metaEl.animate(
          [
            { transform: "translate3d(0, 0, 0)" },
            { transform: `translate3d(${-dir * 6}px, 0, 0)`, offset: 0.34 },
            { transform: "translate3d(0, 0, 0)" },
          ],
          {
            duration: 480,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            fill: "none",
          },
        );
      }
      dispatchFieldPulse(dir);
      warmNeighbors(toIdx);
    });
  };

  // 100% GPU-Composited WAAPI Turn / Settle (immune to main-thread canvas load!)
  const animateTurnTo = (
    target: 0 | 1,
    dir: 1 | -1,
    opts: { durationMs?: number; fromClick?: boolean; velocity?: number } = {},
  ) => {
    cancelScrubRaf();
    cancelWaapi();
    prepareTurn(dir);

    const startP = turnProgress;
    const deltaP = target - startP;

    if (prefersReducedMotion() || Math.abs(deltaP) < 0.002) {
      if (target === 1 && turnToIdx !== null) {
        triggerMetaFeedback(turnToIdx, dir);
        commitTurnImmediate();
      } else {
        resetRigStatic();
      }
      return;
    }

    nextFace.style.visibility = "visible";
    nextFace.setAttribute("aria-hidden", "false");

    const fromClick = Boolean(opts.fromClick);
    const speedBoost = clamp((opts.velocity || 0) * 140, 0, 150);
    const duration =
      opts.durationMs ??
      (fromClick
        ? 560
        : target === 1
          ? clamp(Math.round(380 * Math.abs(deltaP) - speedBoost), 170, 400)
          : clamp(Math.round(280 * Math.abs(deltaP)), 140, 280));

    const easing = fromClick
      ? "cubic-bezier(0.38, 0.05, 0.22, 1)"
      : "cubic-bezier(0.22, 1, 0.36, 1)";

    // Multi-point keyframes bake the curved Z-pullback right into GPU compositor interpolation
    const STEPS = 5;
    const rigFrames: Keyframe[] = [];
    const curShadeFrames: Keyframe[] = [];
    const nxtShadeFrames: Keyframe[] = [];
    const curSheenFrames: Keyframe[] = [];
    const nxtSheenFrames: Keyframe[] = [];

    for (let i = 0; i <= STEPS; i++) {
      const frac = i / STEPS;
      const p = startP + deltaP * frac;
      const sheenWave = Math.sin(p * Math.PI);
      rigFrames.push({ transform: computeRigTransform(dir, p), offset: frac });
      curShadeFrames.push({ opacity: Number((0.34 * p).toFixed(3)), offset: frac });
      nxtShadeFrames.push({ opacity: Number((0.34 * (1 - p)).toFixed(3)), offset: frac });
      curSheenFrames.push({ opacity: Number((0.68 * sheenWave).toFixed(3)), offset: frac });
      nxtSheenFrames.push({ opacity: Number((0.8 * sheenWave).toFixed(3)), offset: frac });
    }

    animTarget = target;
    animStartP = startP;
    animDuration = duration;

    const timing: KeyframeAnimationOptions = { duration, easing, fill: "forwards" };
    rigAnim = rig.animate(rigFrames, timing);
    if (curEntry) {
      curShadeAnim = curEntry.photoShade.animate(curShadeFrames, timing);
      curSheenAnim = curEntry.frameSheen.animate(curSheenFrames, timing);
    }
    if (nxtEntry) {
      nxtShadeAnim = nxtEntry.photoShade.animate(nxtShadeFrames, timing);
      nxtSheenAnim = nxtEntry.frameSheen.animate(nxtSheenFrames, timing);
    }

    const thisAnim = rigAnim;
    thisAnim.onfinish = () => {
      if (rigAnim !== thisAnim) return;
      if (animTarget === 1) {
        commitTurnImmediate();
      } else {
        resetRigStatic();
      }
    };

    if (target === 1 && turnToIdx !== null) {
      triggerMetaFeedback(turnToIdx, dir);
    }
  };

  const step = (dir: 1 | -1) => {
    if (slides.length <= 1) return;

    if (rigAnim !== null) {
      if (animTarget === 1) {
        commitTurnImmediate();
      } else {
        resetRigStatic();
      }
    } else if (turnDir !== null && turnProgress > 0) {
      resetRigStatic();
    }

    const toIdx = (activeIdx + dir + slides.length) % slides.length;
    if (activeIdx === toIdx) return;

    turnProgress = 0;
    animateTurnTo(1, dir, { fromClick: true });
  };

  // Pre-decode adjacent photos once this carousel nears the viewport
  if (typeof IntersectionObserver !== "undefined") {
    const warmIo = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          warmNeighbors(activeIdx);
          warmIo.disconnect();
        }
      },
      { rootMargin: "1200px 0px" },
    );
    warmIo.observe(carousel);
  } else {
    warmNeighbors(activeIdx);
  }

  // Keep cached stage metrics & frame size updated ONLY when viewport resizes
  const stageRo = new ResizeObserver(() => {
    measureStageMetrics();
    if (turnDir !== null || rigAnim !== null) return;
    const entry = faceCache.get(activeIdx);
    if (entry) applyFrameBox(entry, activeIdx);
  });
  stageRo.observe(cubeViewport);

  // Nav button listeners
  prevBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    step(-1);
  });
  nextBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    step(1);
  });

  const openLightboxAt = (idx: number) => {
    const lb = ensureTravelLightbox();
    lb.open(slides, idx, (newIdx) => {
      activeIdx = newIdx;
      resetRigStatic();
      renderExifBar(activeIdx, 1, false);
      warmNeighbors(activeIdx);
    });
  };

  // Prevent native browser image ghost dragging
  cubeViewport.addEventListener("dragstart", (e) => {
    e.preventDefault();
  });

  // Keyboard Enter / Space on focused viewport opens lightbox
  cubeViewport.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openLightboxAt(activeIdx);
    }
  });

  // ── 1. Interactive 1:1 Pointer / Touch Drag-to-Rotate + Click-to-Lightbox ─
  let activePointerId: number | null = null;
  let dragIntent: "none" | "undecided" | "horizontal" | "vertical" = "none";
  let downOnFrame = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragBaseDx = 0;
  let lastPointerX = 0;
  let lastPointerTime = 0;
  let velocityX = 0;
  let dragSpanPx = 300;

  const endPointerDrag = (pointerId: number, cancelled: boolean) => {
    if (activePointerId !== pointerId) return;
    activePointerId = null;

    if (cubeViewport.hasPointerCapture(pointerId)) {
      try {
        cubeViewport.releasePointerCapture(pointerId);
      } catch {
        // ignore if already released
      }
    }

    // Flush any queued scrub progress before deciding commit vs snap-back
    if (pendingScrubDir !== null) {
      const d = pendingScrubDir;
      const p = pendingScrubP;
      cancelScrubRaf();
      applyScrubState(d, p);
    }

    const wasUndecided = dragIntent === "undecided";
    const wasHorizontal = dragIntent === "horizontal";
    const clickedFrame = downOnFrame;
    dragIntent = "none";
    downOnFrame = false;
    cubeViewport.classList.remove("is-dragging");

    if (!cancelled && wasUndecided && clickedFrame && rigAnim === null) {
      openLightboxAt(activeIdx);
      return;
    }

    if (!wasHorizontal || turnDir === null) return;

    const dirVelocity = -turnDir * velocityX;
    const shouldCommit = cancelled
      ? turnProgress >= 0.5
      : turnProgress >= 0.26 || (dirVelocity > 0.28 && turnProgress >= 0.04);

    if (shouldCommit) {
      animateTurnTo(1, turnDir, { velocity: Math.max(0, dirVelocity) });
    } else {
      animateTurnTo(0, turnDir);
    }
  };

  cubeViewport.addEventListener("pointerdown", (e: PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest("button")) return;

    downOnFrame = Boolean((e.target as HTMLElement | null)?.closest("[data-photo-frame]"));

    if (slides.length <= 1) {
      if (!downOnFrame) return;
      activePointerId = e.pointerId;
      dragIntent = "undecided";
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      return;
    }

    if (wheelSnapTimer !== undefined) {
      clearTimeout(wheelSnapTimer);
      wheelSnapTimer = undefined;
    }
    wheelAccum = 0;

    dragBaseDx = 0;
    const curBox = computeFrameBox(activeIdx);
    dragSpanPx = clamp(curBox.w * 0.85, 210, 380);

    if (rigAnim !== null) {
      if (animTarget === 1) {
        commitTurnImmediate();
      } else if (turnDir !== null) {
        // Catch snap-back mid-air from its approximate WAAPI progress
        const ct = typeof rigAnim.currentTime === "number" ? rigAnim.currentTime : 0;
        const frac = animDuration > 0 ? clamp(ct / animDuration, 0, 1) : 1;
        const approxP = animStartP * (1 - frac);
        const caughtDir = turnDir;
        cancelWaapi();
        applyScrubState(caughtDir, approxP);
        dragBaseDx = -caughtDir * approxP * dragSpanPx;
      }
    }

    activePointerId = e.pointerId;
    dragIntent = "undecided";
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    lastPointerX = e.clientX;
    lastPointerTime = performance.now();
    velocityX = 0;
  });

  cubeViewport.addEventListener("pointermove", (e: PointerEvent) => {
    if (activePointerId !== e.pointerId) return;

    const rawDx = e.clientX - dragStartX;
    const rawDy = e.clientY - dragStartY;

    if (dragIntent === "undecided") {
      if (Math.hypot(rawDx, rawDy) < 6) return;
      if (slides.length <= 1 || Math.abs(rawDy) > Math.abs(rawDx) * 1.15) {
        dragIntent = "vertical";
        return;
      }
      dragIntent = "horizontal";
      cubeViewport.classList.add("is-dragging");
      try {
        cubeViewport.setPointerCapture(e.pointerId);
      } catch {
        // ignore synthetic events
      }
    }

    if (dragIntent !== "horizontal") return;

    const now = performance.now();
    const dt = now - lastPointerTime;
    if (dt > 0) {
      const instV = (e.clientX - lastPointerX) / dt;
      velocityX = velocityX * 0.4 + instV * 0.6;
      lastPointerX = e.clientX;
      lastPointerTime = now;
    }

    const totalDx = dragBaseDx + rawDx;
    if (Math.abs(totalDx) < 0.5) {
      if (turnDir !== null) scheduleScrub(turnDir, 0);
      return;
    }

    const dir: 1 | -1 = totalDx < 0 ? 1 : -1;
    const progress = clamp(Math.abs(totalDx) / dragSpanPx, 0, 1);
    scheduleScrub(dir, progress);
  });

  cubeViewport.addEventListener("pointerup", (e: PointerEvent) => {
    endPointerDrag(e.pointerId, false);
  });

  cubeViewport.addEventListener("pointercancel", (e: PointerEvent) => {
    endPointerDrag(e.pointerId, true);
  });

  // ── 2. Interactive Trackpad / Horizontal Wheel Swipe-to-Rotate ────────────
  let wheelAccum = 0;
  let wheelInInertia = false;
  let wheelLockedUntil = 0;
  let wheelLastEventTime = 0;
  let wheelPrevAbsDelta = 0;
  let wheelSnapTimer: ReturnType<typeof setTimeout> | undefined;

  cubeViewport.addEventListener(
    "wheel",
    (e: WheelEvent) => {
      if (slides.length <= 1) return;
      if (dragIntent === "horizontal") return;

      const absX = Math.abs(e.deltaX);
      const absY = Math.abs(e.deltaY);
      const isHorizontal = absX > absY * 1.15 && absX >= 1.5;
      const isShiftWheel = e.shiftKey && absY >= 1.5;

      if (!isHorizontal && !isShiftWheel) {
        return;
      }

      e.preventDefault();

      const rawDelta = isHorizontal ? e.deltaX : e.deltaY;
      const delta = e.deltaMode === 1 ? rawDelta * 28 : rawDelta;
      const absDelta = Math.abs(delta);
      const now = performance.now();
      const gapMs = now - wheelLastEventTime;
      wheelLastEventTime = now;

      if (wheelInInertia) {
        const gestureEnded = gapMs > 155;
        const freshIntent = now > wheelLockedUntil && absDelta > wheelPrevAbsDelta * 1.65 && absDelta > 12;
        wheelPrevAbsDelta = absDelta;
        if (!gestureEnded && !freshIntent) {
          return;
        }
        wheelInInertia = false;
      }

      wheelPrevAbsDelta = absDelta;

      if (rigAnim !== null) {
        if (animTarget === 1) return;
        cancelWaapi();
      }

      wheelAccum += delta;
      const dir: 1 | -1 = wheelAccum >= 0 ? 1 : -1;
      const WHEEL_COMMIT_PX = 76;
      const WHEEL_SPAN_PX = 165;
      const progress = clamp(Math.abs(wheelAccum) / WHEEL_SPAN_PX, 0, 0.92);

      if (wheelSnapTimer !== undefined) {
        clearTimeout(wheelSnapTimer);
        wheelSnapTimer = undefined;
      }

      if (Math.abs(wheelAccum) >= WHEEL_COMMIT_PX) {
        wheelAccum = 0;
        wheelInInertia = true;
        wheelLockedUntil = now + 420;
        applyScrubState(dir, progress);
        animateTurnTo(1, dir, { velocity: 0.55 });
        return;
      }

      scheduleScrub(dir, progress);

      wheelSnapTimer = setTimeout(() => {
        wheelSnapTimer = undefined;
        wheelAccum = 0;
        if (pendingScrubDir !== null) {
          const d = pendingScrubDir;
          const p = pendingScrubP;
          cancelScrubRaf();
          applyScrubState(d, p);
        }
        if (turnDir !== null && rigAnim === null && dragIntent !== "horizontal") {
          animateTurnTo(0, turnDir);
        }
      }, 140);
    },
    { passive: false },
  );

  // Initial sync
  frameTarget.style.removeProperty("--frame-height");
  measureStageMetrics();
  resetRigStatic();
  renderExifBar(activeIdx, 1, false);

  const controller: FrameController = { carousel, step };
  controllers.set(carousel, controller);
}

function bindGlobalHandlers() {
  if (!globalKeyBound) {
    globalKeyBound = true;
    window.addEventListener(
      "keydown",
      (e: KeyboardEvent) => {
        if (travelLightbox?.isOpen()) {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopImmediatePropagation();
            travelLightbox.close();
            return;
          }
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            e.stopImmediatePropagation();
            travelLightbox.step(e.key === "ArrowRight" ? 1 : -1);
            return;
          }
          return;
        }

        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        const target = e.target as HTMLElement | null;
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
          return;
        }

        const focusedCarousel = target?.closest<HTMLElement>("[data-carousel]");
        const activeCarousel =
          focusedCarousel ||
          document.querySelector<HTMLElement>(".travel-page .screen.is-active [data-carousel]") ||
          document.querySelector<HTMLElement>(".travel-page .screen.entry [data-carousel]");

        if (!activeCarousel) return;
        const ctrl = controllers.get(activeCarousel);
        if (!ctrl) return;

        e.preventDefault();
        e.stopImmediatePropagation();
        ctrl.step(e.key === "ArrowRight" ? 1 : -1);
      },
      { capture: true },
    );
  }

  if (!globalSwapBound) {
    globalSwapBound = true;
    document.addEventListener("astro:before-swap", () => {
      travelLightbox?.close();
    });
  }
}

export function initTravelPrismCarousels() {
  bindGlobalHandlers();
  document.querySelectorAll<HTMLElement>("[data-carousel]").forEach((carousel) => {
    setupCarousel(carousel);
  });
}
