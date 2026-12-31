// Nexora Buddy has no backend accounts or auth server - everything lives in
// this browser's localStorage. So "password" here means a local passcode
// lock: it stops someone glancing at this device from opening the app, but
// it is NOT account security. Never treat it as one. We still hash it
// (SHA-256 via the browser's built-in SubtleCrypto) rather than storing it
// in plain text, as basic hygiene for what's saved to disk.

export async function hashPasscode(passcode: string): Promise<string> {
  const data = new TextEncoder().encode(passcode);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function verifyPasscode(passcode: string, hash: string): Promise<boolean> {
  const candidate = await hashPasscode(passcode);
  return candidate === hash;
}
