import { NextRequest, NextResponse } from "next/server";

export async function GET(req: NextRequest) {
  try {
    const fileUrl = req.nextUrl.searchParams.get("url");
    const rawFilename = req.nextUrl.searchParams.get("filename") || "konn3ct-attachment";

    if (!fileUrl) {
      return NextResponse.json({ error: "Missing url parameter" }, { status: 400 });
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(fileUrl);
    } catch {
      return NextResponse.json({ error: "Invalid url parameter" }, { status: 400 });
    }

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      return NextResponse.json({ error: "Unsupported protocol" }, { status: 400 });
    }

    const upstreamRes = await fetch(parsedUrl.toString());
    if (!upstreamRes.ok) {
      return NextResponse.json(
        { error: `Upstream responded with ${upstreamRes.status}` },
        { status: upstreamRes.status }
      );
    }

    const contentType =
      upstreamRes.headers.get("content-type") || "application/octet-stream";
    const safeFilename = rawFilename.replace(/["\\\r\n]/g, "_");
    const encodedFilename = encodeURIComponent(rawFilename);
    const buffer = await upstreamRes.arrayBuffer();

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="${safeFilename}"; filename*=UTF-8''${encodedFilename}`,
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (error) {
    console.error("Attachment download proxy error:", error);
    return NextResponse.json({ error: "Failed to download attachment" }, { status: 500 });
  }
}
