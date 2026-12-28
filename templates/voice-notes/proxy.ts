import { createHash, timingSafeEqual } from "node:crypto"
import { NextResponse, type NextRequest } from "next/server"

/**
 * Whoever can open this site can spend your credit. So it asks for the password in
 * NOTES_PASSWORD, and accepts any name. Without a password it works only in development.
 */
export function proxy(request: NextRequest) {
  const password = process.env.NOTES_PASSWORD
  if (!password && process.env.NODE_ENV !== "development")
    return new NextResponse("Set NOTES_PASSWORD, and deploy again.", {
      status: 500,
    })
  if (password && !hasPassword(request, password))
    return new NextResponse("This site needs a password.", {
      status: 401,
      headers: {
        "WWW-Authenticate": 'Basic realm="Voice notes", charset="UTF-8"',
      },
    })
  // A browser adds the password to every request, also to one that another site has caused.
  // It says so in this header, which a page cannot change.
  const reads = request.method === "GET" || request.method === "HEAD"
  if (!reads && request.headers.get("sec-fetch-site") !== "same-origin")
    return new NextResponse("This request came from elsewhere.", {
      status: 403,
    })
  return NextResponse.next()
}

function hasPassword(request: NextRequest, password: string) {
  const [scheme, credentials] =
    request.headers.get("authorization")?.split(" ") ?? []
  if (scheme !== "Basic" || !credentials) return false
  const given = Buffer.from(credentials, "base64").toString()
  // Digests have the same length, and comparing them does not tell by its speed how much was right.
  const digest = (text: string) => createHash("sha256").update(text).digest()
  return timingSafeEqual(
    digest(given.slice(given.indexOf(":") + 1)),
    digest(password)
  )
}

export const config = {
  // Browsers ask for these without the password. They contain nothing private.
  matcher: "/((?!(?:manifest\\.webmanifest|icon\\.svg|apple-icon\\.png)$).*)",
}
