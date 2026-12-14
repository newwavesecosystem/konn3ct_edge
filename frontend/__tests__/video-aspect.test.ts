import { describe, it, expect } from "vitest";
import { computeVideoFitMode } from "../lib/video-aspect";

describe("Google Meet–Style Orientation-Aware Video Framing", () => {
  it("uses cover for Desktop 16:9 camera inside Desktop 16:9 tile (edge-to-edge fill)", () => {
    expect(
      computeVideoFitMode({
        videoWidth: 1280,
        videoHeight: 720,
        tileWidth: 640,
        tileHeight: 360,
      })
    ).toBe("cover");
  });

  it("uses contain for Mobile 9:16 portrait camera inside Desktop 16:9 tile (no head/body cropping)", () => {
    expect(
      computeVideoFitMode({
        videoWidth: 720,
        videoHeight: 1280,
        tileWidth: 640,
        tileHeight: 360,
      })
    ).toBe("contain");
  });

  it("uses contain for Desktop 16:9 landscape camera inside Mobile portrait tile (no side cropping)", () => {
    expect(
      computeVideoFitMode({
        videoWidth: 1280,
        videoHeight: 720,
        tileWidth: 360,
        tileHeight: 640,
      })
    ).toBe("contain");
  });

  it("uses contain when aspect mismatch exceeds 1.35x (e.g. 16:9 inside square tile)", () => {
    expect(
      computeVideoFitMode({
        videoWidth: 1280,
        videoHeight: 720,
        tileWidth: 300,
        tileHeight: 300,
      })
    ).toBe("contain");
  });

  it("respects global forceOriginalRatio and per-tile userOverride", () => {
    expect(
      computeVideoFitMode({
        videoWidth: 1280,
        videoHeight: 720,
        tileWidth: 640,
        tileHeight: 360,
        forceOriginalRatio: true,
      })
    ).toBe("contain");

    expect(
      computeVideoFitMode({
        videoWidth: 720,
        videoHeight: 1280,
        tileWidth: 640,
        tileHeight: 360,
        userOverride: "cover",
      })
    ).toBe("cover");
  });
});
