export type DispositionType = 'inline' | 'attachment';

/**
 * RFC 6266 `Content-Disposition` with an ASCII fallback and the UTF-8
 * `filename*` form, so names like "férias.mp4" survive every browser.
 */
export function buildContentDisposition(
  type: DispositionType,
  fileName: string,
): string {
  const ascii = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
