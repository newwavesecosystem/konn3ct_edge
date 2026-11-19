import React from "react";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MeetingInfoPanel } from "../MeetingInfoPanel";
import * as meetingContext from "@/lib/meeting-context";

vi.mock("@/lib/meeting-context", () => ({
  useMeeting: vi.fn(),
}));

const mockUseMeeting = meetingContext.useMeeting as any;

const baseState = {
  meetingInfo: {
    roomName: "Konn3ct Room",
    roomSlug: "konn3ct",
    roomType: "meeting",
    hostName: "Odejinmi Samuel",
    maxParticipants: 100,
    isWaitingRoomEnabled: true,
    meetingLink: "https://meet.konn3ct.com/join/konn3ct",
  },
  participants: [{ id: "u1", userId: "u1", name: "Odejinmi Samuel", role: "host" }],
  meetingDuration: 120,
  userDuration: 120,
  totalDonations: 0,
  donationsByCurrency: {},
  currentUser: { id: "u1", userId: "u1", name: "Odejinmi Samuel", role: "host" },
  roomFeatureFlags: { donationsEnabled: true },
  roomSettings: { bypassWaitingRoom: false },
  isRecording: false,
  recordingStatus: "idle",
};

describe("MeetingInfoPanel Donations Display", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("displays ₦0.00 initially and updates with Naira (₦) or Dollars ($) as donations increase", () => {
    mockUseMeeting.mockReturnValue(baseState);
    const { rerender } = render(<MeetingInfoPanel />);

    // 1. Default initial display is Naira (₦0.00)
    expect(screen.getByTestId("total-donations-display")).toHaveTextContent("₦0.00");

    // 2. User donates ₦5,000 in NGN -> amount increases and displays in Naira
    mockUseMeeting.mockReturnValue({
      ...baseState,
      totalDonations: 5000,
      donationsByCurrency: { NGN: 5000 },
    });
    rerender(<MeetingInfoPanel />);
    expect(screen.getByTestId("total-donations-display")).toHaveTextContent("₦5,000.00");
    expect(screen.getByTestId("total-donations-display")).not.toHaveTextContent("$");

    // 3. Another donation of ₦2,500 in NGN -> increases to ₦7,500.00
    mockUseMeeting.mockReturnValue({
      ...baseState,
      totalDonations: 7500,
      donationsByCurrency: { NGN: 7500 },
    });
    rerender(<MeetingInfoPanel />);
    expect(screen.getByTestId("total-donations-display")).toHaveTextContent("₦7,500.00");

    // 4. Additional donation of $50 in USD -> displays both ₦7,500.00 and $50.00
    mockUseMeeting.mockReturnValue({
      ...baseState,
      totalDonations: 7550,
      donationsByCurrency: { NGN: 7500, USD: 50 },
    });
    rerender(<MeetingInfoPanel />);
    expect(screen.getByTestId("total-donations-display")).toHaveTextContent("₦7,500.00");
    expect(screen.getByTestId("total-donations-display")).toHaveTextContent("$50.00");
  });
});
