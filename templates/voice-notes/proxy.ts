import { createHash, timingSafeEqual } from "node:crypto"
import { NextResponse, type NextRequest } from "next/server"

/**
 * Whoever can open this site can spend your credit. So it asks for the password in
 * NOTES_PASSWORD, and accepts any name. Without a password it works only in development.
 */
export function proxy(request: NextRequest) {
  const password = process.env.NOTES_PASSWORD
  if (!password) {
    if (process.env.NODE_ENV === "development") return NextResponse.next()
    return new NextResponse("Set NOTES_PASSWORD, and deploy again.", {
      status: 500,
    })
  }
  const [scheme, credentials] =
    request.headers.get("authorization")?.split(" ") ?? []
  if (scheme === "Basic" && credentials) {
    const given = Buffer.from(credentials, "base64").toString()
    if (isSame(given.slice(given.indexOf(":") + 1), password))
      return NextResponse.next()
  }
  return new NextResponse("This site needs a password.", {
    status: 401,
    headers: {
      "WWW-Authenticate": 'Basic realm="Voice notes", charset="UTF-8"',
    },
  })
}

/** Compares without telling by its speed how much was right. */
function isSame(one: string, other: string) {
  const digest = (text: string) => createHash("sha256").update(text).digest()
  return timingSafeEqual(digest(one), digest(other))
}

export const config = {
  // Browsers ask for these without the password. They contain nothing private.
  matcher: "/((?!manifest.webmanifest|icon.svg|apple-icon.png).*)",
}
