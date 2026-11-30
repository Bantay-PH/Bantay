/* Telemetry shared between the 3D scenes and the DOM HUD. Plain mutable
   object: scenes write every frame, the HUD reads on its own animation frame,
   so React never re-renders for it. */
export const hud = {
  active: false,
  lat: NaN as number,
  lon: NaN as number,
  elev: NaN as number,
  altKm: NaN as number,
  heading: 0,
};
