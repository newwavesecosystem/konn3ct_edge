import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

describe("MeetingShell — React Rules of Hooks (Prevents Minified React Error #310)", () => {
  it("calls useAudioHealthDiagnostics and useSessionDataUsage before any conditional early return", () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, "../components/meeting/MeetingShell.tsx"),
      "utf8"
    );

    const firstEarlyReturnIdx = src.indexOf("if (webrtcStatus === 'waiting' || isPreAdmissionConnecting)");
    const audioHealthHookIdx = src.indexOf("useAudioHealthDiagnostics(");
    const sessionDataHookIdx = src.indexOf("useSessionDataUsage(");

    expect(firstEarlyReturnIdx).toBeGreaterThan(-1);
    expect(audioHealthHookIdx).toBeGreaterThan(-1);
    expect(sessionDataHookIdx).toBeGreaterThan(-1);

    expect(audioHealthHookIdx).toBeLessThan(firstEarlyReturnIdx);
    expect(sessionDataHookIdx).toBeLessThan(firstEarlyReturnIdx);
  });
});
