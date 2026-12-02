/**
 * Navegadores serializam color-mix() como "color(srgb r g b / a)", que canvas de versões
 * antigas do Chromium (VS Code 1.90) não entende; converte para rgba().
 */
export function canvasColor(value: string): string {
  const m = /^color\(srgb\s+([\d.e+-]+)\s+([\d.e+-]+)\s+([\d.e+-]+)(?:\s*\/\s*([\d.e+-]+%?))?\s*\)$/i.exec(
    value.trim(),
  );
  if (!m) return value.trim() || '#000';
  const ch = (v: string | undefined) => Math.round(Math.min(1, Math.max(0, Number(v))) * 255);
  const alphaRaw = m[4];
  const alpha =
    alphaRaw === undefined
      ? 1
      : alphaRaw.endsWith('%')
        ? Number(alphaRaw.slice(0, -1)) / 100
        : Number(alphaRaw);
  return `rgba(${ch(m[1])}, ${ch(m[2])}, ${ch(m[3])}, ${Number.isFinite(alpha) ? alpha : 1})`;
}
