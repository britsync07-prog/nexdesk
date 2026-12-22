// Cloudflare Pages Function that proxies same-origin /api/* requests to the NexDesk Worker.
// Preserves the HTTP method, body, headers, path, and query string, then streams the response back.

const api = "https://nexdesk-api.mehedy303.workers.dev";

// Forwards the incoming request to the upstream Worker and returns its response.
// Removes encoding headers because the platform may re-encode the streamed body.
export async function onRequest(context: { request: Request }) {
  const url = new URL(context.request.url);
  const upstream = new Request(`${api}${url.pathname}${url.search}`, context.request);
  const result = await fetch(upstream);
  const headers = new Headers(result.headers);
  // Avoid mismatched Content-Encoding/Content-Length after the response body is re-streamed.
  headers.delete("content-encoding");
  headers.delete("content-length");
  return new Response(result.body, { status: result.status, headers });
}
