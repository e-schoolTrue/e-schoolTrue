/**
 * Géométrie pure de l'éditeur de photo (recadrage, rotation, zoom).
 * Séparée du composant canvas pour être testable sans DOM.
 */
export interface PhotoTransform {
  rotation: number;
  zoom: number;
  offsetX: number;
  offsetY: number;
}

export interface Size {
  width: number;
  height: number;
}

export function normalizeRotation(rotation: number): number {
  const r = Math.round((Number(rotation) || 0) / 90) * 90;
  return ((r % 360) + 360) % 360;
}

/** Dimensions de l'image pivotée (rotation 0/90/180/270). */
export function rotatedSize(width: number, height: number, rotation: number): Size {
  const r = normalizeRotation(rotation);
  return r === 90 || r === 270 ? { width: height, height: width } : { width, height };
}

/** Échelle de base "cover" pour que l'image remplisse entièrement le cadre. */
export function coverScale(image: Size, frame: Size, rotation: number): number {
  const r = rotatedSize(image.width, image.height, rotation);
  if (r.width <= 0 || r.height <= 0 || frame.width <= 0 || frame.height <= 0) return 1;
  return Math.max(frame.width / r.width, frame.height / r.height);
}

/** Borne les déplacements pour que le cadre reste toujours couvert. */
export function clampOffsets(
  offsetX: number,
  offsetY: number,
  image: Size,
  frame: Size,
  rotation: number,
  zoom: number
): { offsetX: number; offsetY: number } {
  const r = rotatedSize(image.width, image.height, rotation);
  const scale = coverScale(image, frame, rotation) * Math.max(1, Number(zoom) || 1);
  const maxX = Math.max(0, (r.width * scale - frame.width) / 2);
  const maxY = Math.max(0, (r.height * scale - frame.height) / 2);
  return {
    offsetX: Math.min(maxX, Math.max(-maxX, Number(offsetX) || 0)),
    offsetY: Math.min(maxY, Math.max(-maxY, Number(offsetY) || 0)),
  };
}

/** Dimensions de sortie (max 500 px de côté) selon le cadre. */
export function outputSize(aspect: 'portrait' | 'square', maxEdge = 500): Size {
  if (aspect === 'square') return { width: maxEdge, height: maxEdge };
  // portrait 3:4
  const height = maxEdge;
  const width = Math.round((height * 3) / 4);
  return { width, height };
}

export function aspectRatio(aspect: 'portrait' | 'square'): number {
  return aspect === 'square' ? 1 : 3 / 4;
}
