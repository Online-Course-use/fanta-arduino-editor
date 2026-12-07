export function allowedParentOrigin(ancestors: ArrayLike<string> | undefined, referrer: string, allowlist: string) {
  try {
    const origin = ancestors?.[0] || new URL(referrer).origin;
    return allowlist.split(",").some(item => item.trim() === origin) && /^https?:\/\//.test(origin) ? origin : null;
  } catch {
    return null;
  }
}
