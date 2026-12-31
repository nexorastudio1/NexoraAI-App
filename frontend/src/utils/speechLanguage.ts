export function speechLocale(text: string, preferred = "", auto = true): string {
  if (!auto) return preferred || "en-US";
  const words = text.toLowerCase().match(/[\p{L}]+/gu) || [];
  const albanian = new Set(["dhe","është","një","për","me","në","të","që","nga","kjo","këtë","mund","ju","shqip","përshëndetje","programuesi","krijoi"]);
  const english = new Set(["the","and","is","are","you","your","this","that","with","for","from","hello","what","how","can","will","yes","thanks","thank"]);
  const sq = words.filter((word) => albanian.has(word)).length;
  const en = words.filter((word) => english.has(word)).length;
  if (sq >= 2 || (sq >= 1 && /[ëç]/i.test(text))) return "sq-AL";
  if (en >= 1 && en > sq) return preferred.toLowerCase().startsWith("en") ? preferred : "en-US";
  return preferred || (typeof navigator !== "undefined" ? navigator.language : "en-US");
}
