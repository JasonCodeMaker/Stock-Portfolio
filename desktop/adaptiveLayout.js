export const REF_CANVAS = {
  "16:9": { width: 1600, height: 900 },
  "21:9": { width: 2100, height: 900 },
};
export const USER_SCALE_LIMITS = { min: 0.85, max: 1.30, step: 0.05, default: 1 };
// The window zoom only enlarges the reference canvas on big screens. Below the canvas the page keeps its design
// size and reflows instead (compact tier, container queries), so 11–12px labels never render smaller than that.
export const ZOOM_LIMITS = { floor: 1, max: 2.5 };
// The 21:9 layout (two columns, docked inspector) needs the wide tier's width in CSS pixels.
export const WIDE_MIN_WIDTH = 1800;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function normalizeUserScale(value) {
  const { min, max, step, default: fallback } = USER_SCALE_LIMITS;
  if (!Number.isFinite(value)) return fallback;
  return Number((Math.round(clamp(value, min, max) / step) * step).toFixed(2));
}

export function resolveAspect(dipWidth, dipHeight, currentAspect) {
  const ratio = dipWidth / Math.max(1, dipHeight);
  if (currentAspect === "16:9") return ratio >= 2.15 ? "21:9" : "16:9";
  if (currentAspect === "21:9") return ratio <= 2.05 ? "16:9" : "21:9";
  return ratio >= 2.10 ? "21:9" : "16:9";
}

// The fitted canvas zoom never drops below the floor; the user's comfort scale then applies on top, both ways.
function zoomFor(aspect, dipWidth, dipHeight, multiplier) {
  const { width, height } = REF_CANVAS[aspect];
  const baseZoom = Math.min(dipWidth / width, dipHeight / height);
  const step = 0.02;
  const zoom = clamp(Math.max(baseZoom, ZOOM_LIMITS.floor) * multiplier, 0.5, ZOOM_LIMITS.max);
  const quantized = Number((Math.round(zoom / step) * step).toFixed(2));
  return { baseZoom, zoomFactor: Math.abs(quantized - 1) <= 0.03 ? 1 : quantized };
}

export function computeDisplayState({ dipWidth, dipHeight, currentAspect, userScaleMultiplier }) {
  const multiplier = normalizeUserScale(userScaleMultiplier);
  let aspect = resolveAspect(dipWidth, dipHeight, currentAspect);
  let fitted = zoomFor(aspect, dipWidth, dipHeight, multiplier);
  if (aspect === "21:9" && dipWidth / fitted.zoomFactor < WIDE_MIN_WIDTH) {
    aspect = "16:9";
    fitted = zoomFor(aspect, dipWidth, dipHeight, multiplier);
  }
  const { width: virtualWidth, height: virtualHeight } = REF_CANVAS[aspect];
  return {
    aspect,
    zoomFactor: fitted.zoomFactor,
    baseZoom: fitted.baseZoom,
    userScaleMultiplier: multiplier,
    aspectRatio: dipWidth / Math.max(1, dipHeight),
    virtualWidth,
    virtualHeight,
  };
}
