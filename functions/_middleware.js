// One address for the whole site: www.nextgenca.co.uk (and any *.pages.dev preview of production) -> https://nextgenca.co.uk, same path, 301.
export async function onRequest(ctx) {
  const u = new URL(ctx.request.url);
  if (u.hostname === "www.nextgenca.co.uk") {
    u.hostname = "nextgenca.co.uk"; u.protocol = "https:"; u.port = "";
    return new Response(null, { status: 301, headers: { Location: u.toString(), "Cache-Control": "public, max-age=86400" } });
  }
  return ctx.next();
}
