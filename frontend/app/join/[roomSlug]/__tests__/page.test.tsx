import React, { Suspense } from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import JoinPage from '../page';

const pushMock = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}));

vi.mock('@/hooks/use-virtual-backgrounds', () => ({
  useVirtualBackgrounds: () => ({ backgrounds: [], addCustomBackground: vi.fn() }),
}));

vi.mock('@/lib/video-processor', () => ({
  VideoProcessor: class MockVideoProcessor {
    stopProcessing = vi.fn();
    setMode = vi.fn();
    startProcessing = vi.fn();
  },
}));

describe('JoinPage (/join/[roomSlug]) - auto_create_account explicit opt-in consent (KV1-PLS-124)', () => {
  const fetchMock = vi.fn();
  const originalHideSignup = process.env.NEXT_PUBLIC_HIDE_SIGNUP_BUTTON;
  const checkboxLabelRegex = /Create a .* account for me automatically using my name and email/i;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    delete process.env.NEXT_PUBLIC_HIDE_SIGNUP_BUTTON;

    vi.stubGlobal('fetch', fetchMock);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockRejectedValue(new Error('No media in test')),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalHideSignup === undefined) {
      delete process.env.NEXT_PUBLIC_HIDE_SIGNUP_BUTTON;
    } else {
      process.env.NEXT_PUBLIC_HIDE_SIGNUP_BUTTON = originalHideSignup;
    }
  });

  async function renderValidatedJoinPage() {
    fetchMock.mockImplementation((url: string) => {
      if (url === '/api/kv4/validate-meeting') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            access_code: false,
            data: { name: 'Meet Samuel', owner: 'Samuel' },
          }),
        });
      }
      if (url === '/api/kv4/join-room') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            sessionToken: 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYXR0ZW5kZWUifQ.sig',
          }),
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });

    const paramsPromise = Promise.resolve({ roomSlug: 'meetsamuel' });
    await act(async () => {
      render(
        <Suspense fallback={<div>loading</div>}>
          <JoinPage params={paramsPromise} />
        </Suspense>
      );
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Join Meeting/i })).toBeInTheDocument();
    });
  }

  it('renders the auto-create account checkbox unchecked by default and sends auto_create_account: false unless opted in', async () => {
    await renderValidatedJoinPage();

    const checkbox = screen.getByRole('checkbox', {
      name: checkboxLabelRegex,
    }) as HTMLInputElement;
    expect(checkbox).not.toBeChecked();

    fireEvent.change(screen.getByPlaceholderText('Enter your name'), {
      target: { value: 'Samji' },
    });
    fireEvent.change(screen.getByPlaceholderText('Enter your email'), {
      target: { value: 'samji@example.com' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Join Meeting/i }));

    await waitFor(() => {
      const joinCall = fetchMock.mock.calls.find(([url]) => url === '/api/kv4/join-room');
      expect(joinCall).toBeDefined();
      const body = JSON.parse(joinCall![1].body);
      expect(body).toMatchObject({
        room: 'meetsamuel',
        name: 'Samji',
        email: 'samji@example.com',
        auto_create_account: false,
      });
    });

    expect(pushMock).toHaveBeenCalledWith('/meeting/meetsamuel');
  });

  it('sends auto_create_account: true only when the user explicitly checks the consent box', async () => {
    await renderValidatedJoinPage();

    const checkbox = screen.getByRole('checkbox', {
      name: checkboxLabelRegex,
    }) as HTMLInputElement;
    expect(checkbox).not.toBeChecked();

    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();

    fireEvent.change(screen.getByPlaceholderText('Enter your name'), {
      target: { value: 'Samji' },
    });
    fireEvent.change(screen.getByPlaceholderText('Enter your email'), {
      target: { value: 'samji@example.com' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Join Meeting/i }));

    await waitFor(() => {
      const joinCall = fetchMock.mock.calls.find(([url]) => url === '/api/kv4/join-room');
      expect(joinCall).toBeDefined();
      const body = JSON.parse(joinCall![1].body);
      expect(body).toMatchObject({
        room: 'meetsamuel',
        name: 'Samji',
        email: 'samji@example.com',
        auto_create_account: true,
      });
    });

    expect(pushMock).toHaveBeenCalledWith('/meeting/meetsamuel');
  });

  it('hides the consent checkbox and sends auto_create_account: false when NEXT_PUBLIC_HIDE_SIGNUP_BUTTON is true', async () => {
    process.env.NEXT_PUBLIC_HIDE_SIGNUP_BUTTON = 'true';
    await renderValidatedJoinPage();

    expect(
      screen.queryByRole('checkbox', {
        name: checkboxLabelRegex,
      })
    ).not.toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('Enter your name'), {
      target: { value: 'Samji' },
    });
    fireEvent.change(screen.getByPlaceholderText('Enter your email'), {
      target: { value: 'samji@example.com' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Join Meeting/i }));

    await waitFor(() => {
      const joinCall = fetchMock.mock.calls.find(([url]) => url === '/api/kv4/join-room');
      expect(joinCall).toBeDefined();
      const body = JSON.parse(joinCall![1].body);
      expect(body).toMatchObject({
        room: 'meetsamuel',
        name: 'Samji',
        email: 'samji@example.com',
        auto_create_account: false,
      });
    });

    expect(pushMock).toHaveBeenCalledWith('/meeting/meetsamuel');
  });
});
