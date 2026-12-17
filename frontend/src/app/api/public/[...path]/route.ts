import { NextRequest, NextResponse } from "next/server";

import { getBackendBaseUrl } from "@/src/lib/backend";

async function proxyRequest(request: NextRequest, params: { path?: string[] }) {
  const targetPath = params.path?.join("/") ?? "";
  const targetUrl = `${getBackendBaseUrl()}/${targetPath}${request.nextUrl.search}`;
  const headers = new Headers();
  headers.set("Accept", "application/json");

  const authHeader = request.headers.get("authorization");
  if (authHeader) {
    headers.set("Authorization", authHeader);
  }

  let body: BodyInit | undefined;
  const contentType = request.headers.get("content-type");

  if (contentType?.includes("multipart/form-data")) {
    const incomingFormData = await request.formData();
    const outgoingFormData = new FormData();

    for (const [key, value] of incomingFormData.entries()) {
      outgoingFormData.append(key, value);
    }

    body = outgoingFormData;
  } else if (request.method !== "GET" && request.method !== "HEAD") {
    const text = await request.text();
    if (text) {
      body = text;
      if (contentType) {
        headers.set("Content-Type", contentType);
      }
    }
  }

  let response: Response;
  try {
    response = await fetch(targetUrl, {
      method: request.method,
      headers,
      body,
      cache: "no-store",
    });
  } catch (err) {
    console.error("[public-proxy] upstream fetch failed", {
      targetUrl,
      method: request.method,
      err,
    });
    return NextResponse.json(
      { error: "Unable to reach the backend service. Please try again in a moment." },
      { status: 502 }
    );
  }

  if (response.status === 204 || response.status === 304) {
    return new NextResponse(null, { status: response.status });
  }

  const responseText = await response.text();
  const responseContentType = response.headers.get("content-type") ?? "";

  if (!response.ok && !responseContentType.includes("application/json")) {
    console.error("[public-proxy] upstream returned non-JSON error", {
      targetUrl,
      method: request.method,
      status: response.status,
      contentType: responseContentType,
      bodyPreview: responseText.slice(0, 200),
    });
    const devHint =
      process.env.NODE_ENV === "development" ? ` (upstream: ${targetUrl})` : "";
    return NextResponse.json(
      { error: `Backend service error (${response.status}). Please try again.${devHint}` },
      { status: response.status }
    );
  }

  return new NextResponse(responseText, {
    status: response.status,
    headers: {
      "Content-Type": responseContentType || "application/json",
    },
  });
}

export async function GET(request: NextRequest, context: { params: Promise<{ path?: string[] }> }) {
  return proxyRequest(request, await context.params);
}

export async function POST(request: NextRequest, context: { params: Promise<{ path?: string[] }> }) {
  return proxyRequest(request, await context.params);
}

export async function PATCH(request: NextRequest, context: { params: Promise<{ path?: string[] }> }) {
  return proxyRequest(request, await context.params);
}

export async function PUT(request: NextRequest, context: { params: Promise<{ path?: string[] }> }) {
  return proxyRequest(request, await context.params);
}

export async function DELETE(request: NextRequest, context: { params: Promise<{ path?: string[] }> }) {
  return proxyRequest(request, await context.params);
}
