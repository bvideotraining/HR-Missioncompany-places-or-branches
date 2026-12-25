const ALLOWED_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

// Keep compressed proof photos compact so they fit cleanly in an isolated
// Firestore photo document without bloating list queries or exceeding free tier.
const MAX_SOURCE_BYTES = 10 * 1024 * 1024;
const MAX_DATA_URL_LENGTH = 88_000;
const TARGET_DIMENSION_STEPS = [720, 600, 480, 360];
const QUALITY_STEPS = [0.68, 0.56, 0.46, 0.36];

export interface CompressedPhotoProof {
  fileName: string;
  mimeType: 'image/jpeg';
  dataUrl: string;
  byteSize: number;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('Could not read the selected image file.'));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode the selected image.'));
    img.src = src;
  });
}

/**
 * Compresses a camera/gallery photo into a lightweight JPEG data URL (<= 88 KB)
 * suitable for lazy on-demand storage in /fm_attendance_photos/{attendanceId}.
 */
export async function compressPhotoProofFile(file: File): Promise<CompressedPhotoProof> {
  if (!ALLOWED_IMAGE_TYPES.has(file.type.toLowerCase())) {
    throw new Error('Unsupported image format. Please choose a JPG, PNG, or WebP photo.');
  }
  if (file.size > MAX_SOURCE_BYTES) {
    throw new Error('Image is too large (max 10 MB before compression).');
  }

  const rawDataUrl = await readFileAsDataUrl(file);
  const img = await loadImage(rawDataUrl);

  const srcW = img.naturalWidth || img.width || 1;
  const srcH = img.naturalHeight || img.height || 1;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Image compression is not supported in this browser.');
  }

  for (const maxEdge of TARGET_DIMENSION_STEPS) {
    const scale = Math.min(1, maxEdge / Math.max(srcW, srcH));
    const targetW = Math.max(1, Math.round(srcW * scale));
    const targetH = Math.max(1, Math.round(srcH * scale));
    canvas.width = targetW;
    canvas.height = targetH;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    for (const q of QUALITY_STEPS) {
      const candidate = canvas.toDataURL('image/jpeg', q);
      if (candidate.length <= MAX_DATA_URL_LENGTH) {
        const approxBytes = Math.round((candidate.length * 3) / 4);
        const safeName = (file.name || `proof_${Date.now()}.jpg`)
          .replace(/[^a-zA-Z0-9._-]/g, '_')
          .slice(0, 120);
        return {
          fileName: safeName.toLowerCase().endsWith('.jpg') || safeName.toLowerCase().endsWith('.jpeg')
            ? safeName
            : `${safeName}.jpg`,
          mimeType: 'image/jpeg',
          dataUrl: candidate,
          byteSize: approxBytes,
        };
      }
    }
  }

  throw new Error('Could not compress this photo small enough for storage. Please retake a simpler photo.');
}
