import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MeetingInfoPanel } from "../MeetingInfoPanel";
import { DonationModal } from "../DonationModal";
import * as meetingContext from "@/lib/meeting-context";

let lastPaystackProps: any = null;
vi.mock("react-paystack", () => ({
  PaystackButton: (props: any) => {
    lastPaystackProps = props;
    return (
      <button
        type="button"
        data-testid="mock-paystack-btn"
        onClick={() => props.onSuccess({ reference: props.reference, status: "success" })}
      >
        {props.text}
      </button>
    );
  },
}));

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

  it("DonationModal keeps a stable reference across timer re-renders and posts to /api/payments/donate/verify", async () => {
    const sendDonationSuccess = vi.fn();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    mockUseMeeting.mockReturnValue({
      ...baseState,
      isDonationActive: true,
      sendDonationSuccess,
    });

    const onClose = vi.fn();
    const { rerender } = render(<DonationModal onClose={onClose} />);

    const amountInput = screen.getByPlaceholderText("0.00");
    fireEvent.change(amountInput, { target: { value: "100" } });

    const firstReference = lastPaystackProps?.reference;
    expect(firstReference).toMatch(/^donate_\d+_10000_NGN_u1$/);

    // Simulate 1-second meetingDuration re-render while Paystack popup is open
    mockUseMeeting.mockReturnValue({
      ...baseState,
      meetingDuration: 121,
      isDonationActive: true,
      sendDonationSuccess,
    });
    rerender(<DonationModal onClose={onClose} />);
    expect(lastPaystackProps?.reference).toBe(firstReference);

    fireEvent.click(screen.getByTestId("mock-paystack-btn"));
    expect(sendDonationSuccess).toHaveBeenCalledWith(100, "NGN");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/payments/donate/verify",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          reference: firstReference,
          amountKobo: 10000,
          currency: "NGN",
          roomId: "konn3ct",
        }),
      })
    );
  });
});
