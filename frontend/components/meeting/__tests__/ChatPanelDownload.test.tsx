import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ChatPanel, resolveAttachmentFilename } from "../ChatPanel";
import * as meetingContext from "@/lib/meeting-context";

vi.mock("@/lib/meeting-context", () => ({
  useMeeting: vi.fn(),
}));

const mockUseMeeting = meetingContext.useMeeting as any;

describe("ChatPanel Save Photo & File Download", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  it("extracts the original filename from message content, URL path, or data URL", () => {
    expect(
      resolveAttachmentFilename(
        "https://kslas.nyc3.digitaloceanspaces.com/konn3ct/chat_files/1234567890abcdef_WhatsApp_Image_2026-11-15_at_17.58.20.jpeg",
        "Shared a file: WhatsApp Image 2026-11-15 at 17.58.20.jpeg"
      )
    ).toBe("WhatsApp Image 2026-11-15 at 17.58.20.jpeg");

    expect(
      resolveAttachmentFilename(
        "https://kslas.nyc3.digitaloceanspaces.com/konn3ct/chat_files/1234567890abcdef_report.pdf",
        "Check out this report"
      )
    ).toBe("report.pdf");

    expect(
      resolveAttachmentFilename("data:image/jpeg;base64,/9j/4AAQSkZJRg==", "📸 Shared a virtual group photo!")
    ).toBe("konn3ct-group-photo.jpg");
  });

  it("downloads cross-origin photo via Blob object URL when Save Photo button is clicked without navigating away", async () => {
    const remoteFileUrl =
      "https://kslas.nyc3.digitaloceanspaces.com/konn3ct/chat_files/1234567890abcdef_WhatsApp_Image_2026-11-15_at_17.58.20.jpeg";

    mockUseMeeting.mockReturnValue({
      chatMessages: [
        {
          id: "msg-1",
          senderId: "u-2",
          senderName: "Lukman",
          senderRole: "attendee",
          content: "Shared a file: WhatsApp Image 2026-11-15 at 17.58.20.jpeg",
          fileUrl: remoteFileUrl,
          timestamp: new Date().toISOString(),
          lifecycleState: "rendered",
        },
      ],
      sendMessage: vi.fn(),
      currentUser: { id: "u-1", name: "Samuel", role: "host" },
      participants: [
        { id: "u-1", userId: "u-1", name: "Samuel", role: "host" },
        { id: "u-2", userId: "u-2", name: "Lukman", role: "attendee" },
      ],
      roomSettings: { chatLocked: false },
      markChatMessageRendered: vi.fn(),
      clearChat: vi.fn(),
    });

    const fakeBlob = new Blob(["fake-image-bytes"], { type: "image/jpeg" });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      blob: async () => fakeBlob,
    } as any);

    const createObjectUrlSpy = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:http://localhost:3000/test-photo-blob");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    let clickedDownloadAttr = "";
    let clickedHrefAttr = "";
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        clickedDownloadAttr = this.download;
        clickedHrefAttr = this.href;
      });

    render(<ChatPanel />);

    const savePhotoBtn = screen.getByRole("button", { name: /save photo/i });
    expect(savePhotoBtn.tagName).toBe("BUTTON");
    expect(savePhotoBtn).toHaveAttribute("type", "button");

    fireEvent.click(savePhotoBtn);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining("/api/download?url=")
      );
      expect(createObjectUrlSpy).toHaveBeenCalledWith(fakeBlob);
      expect(anchorClickSpy).toHaveBeenCalled();
    });

    expect(clickedDownloadAttr).toBe("WhatsApp Image 2026-11-15 at 17.58.20.jpeg");
    expect(clickedHrefAttr).toBe("blob:http://localhost:3000/test-photo-blob");

    fetchSpy.mockRestore();
    createObjectUrlSpy.mockRestore();
    anchorClickSpy.mockRestore();
  });
});
