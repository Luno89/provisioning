export interface DualBoundaryOptions {
  maxChars?: number;
  headRatio?: number;
}

const DEFAULT_MAX_CHARS = 30_000;
const DEFAULT_HEAD_RATIO = 0.20;

export function clampDualBoundary(
  text: string,
  options: DualBoundaryOptions = {},
): string {
  if (!text) return '';
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;
  if (text.length <= maxChars) return text;

  const headRatio = Math.max(0, Math.min(1, options.headRatio ?? DEFAULT_HEAD_RATIO));
  const headChars = Math.floor(maxChars * headRatio);
  const tailChars = maxChars - headChars;
  const omitted = text.length - maxChars;

  const notice = `\n\n... [${omitted.toLocaleString()} characters omitted from middle — inspect specific file or run with filters if more detail is needed] ...\n\n`;

  if (headChars <= 0) {
    return `... [${omitted.toLocaleString()} characters omitted from start] ...\n\n${text.slice(-tailChars)}`;
  }
  if (tailChars <= 0) {
    return `${text.slice(0, headChars)}\n\n... [${omitted.toLocaleString()} characters omitted from end] ...`;
  }

  const head = text.slice(0, headChars);
  const tail = text.slice(-tailChars);

  return `${head}${notice}${tail}`;
}
