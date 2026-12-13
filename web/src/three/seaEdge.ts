import type { SceneFrame } from "../lib/terrain";

/** The open sea drawn beyond the map's satellite tile: darker than the imagery's ocean, so the tile's sea
    deepens into it and the islands sit in a sea that runs to the horizon instead of on a floating rectangle. */
export const SEA_BEYOND = "#0a1922";

/** Edge settings for the country map's terrain (both the quick first mesh and the tiles), so its edges blend
    into SeaBeyond: the ocean over the outer ~15% of the width (about 220 km), land only over the outer ~40 km
    (the northernmost Philippine islet, Y'Ami, is about 53 km in from the edge), heights easing to sea level. */
export const overviewEdge = (frame: SceneFrame) => ({
  edgeFade: frame.sizeX * 0.15,
  edgeColor: SEA_BEYOND,
  edgeLand: 0.18,
  edgeTaper: true,
});
