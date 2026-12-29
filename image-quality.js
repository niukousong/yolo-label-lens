const pixels = 64 * 64;
export const imageRules = Object.freeze({dark: 25, bright: 230, flat: 2, lowContrast: 10});

// Estimate brightness and contrast from an opaque, white-backed thumbnail.
// Near-constant luma can occur in valid scenes, including ones with color detail.
export function measureImage(rgba) {
  if (!(rgba instanceof Uint8ClampedArray) || rgba.length !== 4 * pixels)
    throw Error('请提供 64 × 64 的 RGBA 缩略图。');

  // Accumulate in thousandths of a luma level to keep both sums exact.
  let sum = 0, squares = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const y = 299 * rgba[i] + 587 * rgba[i + 1] + 114 * rgba[i + 2];
    sum += y;
    squares += y * y;
  }
  const mean = sum / pixels;
  const deviation = Math.sqrt(Math.max(0, squares / pixels - mean * mean));
  const brightness = Math.round(mean / 100) / 10;
  const contrast = Math.round(deviation / 100) / 10;

  // Apply cutoffs to the displayed values so the report is reproducible.
  const flags = [];
  if (brightness <= imageRules.dark) flags.push('dark');
  else if (brightness >= imageRules.bright) flags.push('bright');
  if (contrast <= imageRules.flat) flags.push('flat');
  else if (contrast <= imageRules.lowContrast) flags.push('lowContrast');
  return {brightness, contrast, flags};
}
