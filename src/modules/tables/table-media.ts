import { imageSize } from 'image-size';
// What may be uploaded and how long an upload URL lives. The extension of the S3 key comes from the type.
// shortcut: images only; add 'video/mp4': 'mp4' (and a bigger size limit) when table videos are needed.
export const MEDIA_CONTENT_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
} as const;

export type MediaContentType = keyof typeof MEDIA_CONTENT_TYPES;

// A presigned PUT cannot limit the size, so confirm checks it (HEAD) and deletes a bigger file.
export const MAX_MEDIA_BYTES = 10 * 1024 * 1024;

// Minutes, not hours: a leaked URL soon becomes useless.
export const UPLOAD_URL_TTL_SECONDS = 5 * 60;

// Gallery links live longer: a page stays open, the images must not break after a few minutes.
// shortcut: every gallery request signs new URLs, so browsers cannot cache the images; serve them
// through a CDN with stable URLs when traffic grows (lesson 33).
export const DOWNLOAD_URL_TTL_SECONDS = 60 * 60;

// An upload URL lives 5 minutes; a pending row this old will never be confirmed.
export const STALE_UPLOAD_MS = 60 * 60 * 1000;

// Rows one run handles: the rest wait for the next run, so one run never takes too long.
export const MEDIA_CLEANUP_BATCH = 100;

// How much of a file is read to check it. JPEG keeps its size after the EXIF block (up to 64 KB) and
// sometimes a colour profile: 16 KB was not enough in a check, 64 KB was; 256 KB leaves room.
// shortcut: a JPEG with even more metadata before its size is rejected; read more or the whole file then.
export const MEDIA_HEAD_BYTES = 256 * 1024;

export type ImageInfo = { type: string; width: number; height: number };

// What the file really is, read from its first bytes (not from what the browser declared).
// null = not an image we can read. type is 'jpg' | 'png' | 'webp' | ..., as in MEDIA_CONTENT_TYPES.
// Sizes are as displayed: a phone photo stored 4000x3000 with EXIF orientation 5-8 is shown 3000x4000.
export function inspectImage(head: Buffer): ImageInfo | null {
  try {
    const { type, width, height, orientation } = imageSize(head);
    if (!type || !width || !height) return null;
    const turned = orientation !== undefined && orientation >= 5;
    return turned ? { type, width: height, height: width } : { type, width, height };
  } catch {
    return null;
  }
}
