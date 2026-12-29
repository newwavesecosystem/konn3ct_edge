import type { Metadata } from "next";

import "./globals.css";
import { Toaster } from "sonner";

import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";

const geistSansVariable = GeistSans.variable;
const geistMonoVariable = GeistMono.variable;

const appName = process.env.NEXT_PUBLIC_APP_NAME || "konn3ct";
const commitSha = (process.env.NEXT_PUBLIC_COMMIT_SHA || process.env.COMMIT_SHA || "").trim();
const buildId = (process.env.NEXT_PUBLIC_BUILD_ID || process.env.BUILD_ID || "").trim();

export const metadata: Metadata = {
  title: `${appName} - Connect on your terms.`,
  description: "Bring your people together for meetings, learning and collaboration.",
  icons: {
    icon: "/icon.png",
  },
  other: {
    ...(commitSha ? { "commit-sha": commitSha } : {}),
    ...(buildId ? { "build-id": buildId } : {}),
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
      <html
        lang="en"
        className={`${geistSansVariable} ${geistMonoVariable} h-full antialiased`}
      >
      <body className="min-h-full flex flex-col bg-background text-foreground font-sans">
        {children}
        <Toaster position="top-right" richColors closeButton />
      </body>
    </html>
  );
}
