// Bitkit rejects the link unless `pubky` is its only query parameter, so nothing may be appended to it.
export function bitkitContactDeeplink(pubky: string): string {
  return `bitkit://contact?pubky=${encodeURIComponent(pubky)}`;
}
