import type { CameraControls } from "@react-three/drei";

/* Phone and touch handling shared by every 3D scene. Evaluated once at load. */
const mq = (q: string) => typeof window !== "undefined" && window.matchMedia(q).matches;

export const IS_PHONE = mq("(max-width: 720px)");
export const IS_TOUCH = mq("(pointer: coarse)");

/** Lighter rendering on phones: a lower pixel-ratio cap and no MSAA (SMAA still smooths edges). */
export const GFX = {
  dpr: (IS_PHONE ? [1, 1.5] : [1, 2]) as [number, number],
  msaa: IS_PHONE ? 0 : 4,
};

/** Map-style touch: one finger pans across the ground, two fingers pinch to zoom and twist or tilt to rotate. */
export function mapTouch(c: CameraControls | null) {
  if (!IS_TOUCH || !c) return;
  // ACTION lives on the camera-controls class; typed loosely to avoid a direct dependency
  const A = (c.constructor as unknown as { ACTION: Record<string, never> }).ACTION;
  c.touches.one = A.TOUCH_TRUCK;
  c.touches.two = A.TOUCH_DOLLY_ROTATE;
  c.touches.three = A.TOUCH_TRUCK;
  c.verticalDragToForward = true;
}

/** The top safe-area inset (notch or status bar) in CSS pixels, measured once. */
let safeTopPx: number | null = null;
export function safeTop(): number {
  if (safeTopPx == null) {
    const probe = document.createElement("div");
    probe.style.cssText = "position:fixed;top:0;height:0;padding-top:env(safe-area-inset-top);visibility:hidden;pointer-events:none";
    document.body.appendChild(probe);
    safeTopPx = parseFloat(getComputedStyle(probe).paddingTop) || 0;
    probe.remove();
  }
  return safeTopPx;
}
