import type { Metadata } from "next";
import { headers } from "next/headers";
import { getAppBranding } from "@/lib/branding";

export interface PublicRecordingMeta {
  title?: string;
  owner?: string;
  roomName?: string;
  isPaid?: boolean;
  priceKobo?: number;
  createdAt?: string;
}

async function resolveOrigin(): Promise<string> {
  try {
    const hdrs = await headers();
    const host = hdrs.get("x-forwarded-host") || hdrs.get("host");
    const proto = hdrs.get("x-forwarded-proto") || (host?.includes("localhost") ? "http" : "https");
    if (host) {
      return `${proto}://${host}`;
    }
  } catch {
    // headers() may be unavailable outside request scope (e.g. unit tests)
  }

  const configured = (process.env.NEXT_PUBLIC_FRONTEND_DOMAIN || process.env.FRONTEND_URL || "meet.konn3ct.com").trim();
  if (/^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, "");
  }
  const proto = configured.includes("localhost") || configured.startsWith("127.0.0.1") ? "http" : "https";
  return `${proto}://${configured.replace(/\/+$/, "")}`;
}

async function fetchPublicRecordingMeta(recordingId: string): Promise<PublicRecordingMeta | null> {
  const backendUrl = (process.env.BACKEND_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(`${backendUrl}/api/recordings/${encodeURIComponent(recordingId)}/public`, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as PublicRecordingMeta;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function buildRecordingMetadata(
  recordingId: string,
  meta: PublicRecordingMeta | null,
  origin: string,
  rawAppName?: string | null
): Metadata {
  const branding = getAppBranding(rawAppName);
  const pageUrl = `${origin}/recordings/${recordingId}`;
  const ogImageUrl = `${origin}${branding.logoPath}`;

  const recordingTitle = meta?.title?.trim() || "Recording Playback";
  const fullTitle = `${recordingTitle} | ${branding.appName}`;

  const descriptionParts: string[] = [];
  if (meta?.title) {
    descriptionParts.push(`Watch "${meta.title}"`);
  } else {
    descriptionParts.push("Watch this meeting recording");
  }
  if (meta?.roomName) {
    descriptionParts.push(`from ${meta.roomName}`);
  }
  if (meta?.owner) {
    descriptionParts.push(`hosted by ${meta.owner}`);
  }
  const description = `${descriptionParts.join(" ")} on ${branding.appName}.`;

  const forceNoIndex = process.env.NEXT_PUBLIC_RECORDING_SEO_INDEX === "false";
  const allowIndex = !forceNoIndex && Boolean(meta) && !meta?.isPaid;

  return {
    title: fullTitle,
    description,
    alternates: {
      canonical: pageUrl,
    },
    icons: {
      icon: branding.logoPath,
    },
    robots: {
      index: allowIndex,
      follow: allowIndex,
    },
    openGraph: {
      type: "video.other",
      title: fullTitle,
      description,
      url: pageUrl,
      siteName: branding.appName,
      images: [
        {
          url: ogImageUrl,
          width: 512,
          height: 512,
          alt: `${branding.appName} Logo`,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: fullTitle,
      description,
      images: [ogImageUrl],
    },
  };
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ recordingId: string }>;
}): Promise<Metadata> {
  const { recordingId } = await params;
  const [origin, meta] = await Promise.all([
    resolveOrigin(),
    fetchPublicRecordingMeta(recordingId),
  ]);
  return buildRecordingMetadata(recordingId, meta, origin);
}

export default async function RecordingPlaybackLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ recordingId: string }>;
}) {
  const { recordingId } = await params;
  const [origin, meta] = await Promise.all([
    resolveOrigin(),
    fetchPublicRecordingMeta(recordingId),
  ]);
  const branding = getAppBranding();

  const jsonLd = meta
    ? {
        "@context": "https://schema.org",
        "@type": "VideoObject",
        name: meta.title || "Recording Playback",
        description: `Watch "${meta.title || "Meeting Recording"}" on ${branding.appName}.`,
        uploadDate: meta.createdAt || undefined,
        thumbnailUrl: `${origin}${branding.logoPath}`,
        url: `${origin}/recordings/${recordingId}`,
        publisher: {
          "@type": "Organization",
          name: branding.appName,
          logo: {
            "@type": "ImageObject",
            url: `${origin}${branding.logoPath}`,
          },
        },
      }
    : null;

  return (
    <>
      {jsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
      )}
      {children}
    </>
  );
}
