/**
 * Media format mapping between canonical media types and Strands block
 * formats (SPEC §4.6). Tables mirror the SDK's `mime` module for the
 * formats the SDK accepts.
 *
 * @packageDocumentation
 */

import type { CanonicalFile, CanonicalFileLocation } from "../core/messages.js";
import type {
  StrandsAudioBlockData,
  StrandsDocumentBlockData,
  StrandsImageBlockData,
  StrandsVideoBlockData,
} from "./types.js";

// Tables mirror the SDK's `mime` module (verified against
// @strands-agents/sdk 1.29.0 `dist/src/mime.js`), per kind: a format
// is only valid for the kinds the SDK accepts it for (QA2-D38).

const IMAGE_FORMAT_BY_MEDIA_TYPE: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/gif": "gif",
  "image/webp": "webp",
};

const AUDIO_FORMAT_BY_MEDIA_TYPE: Readonly<Record<string, string>> = {
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/opus": "opus",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/vnd.wave": "wav",
  "audio/aac": "aac",
  "audio/flac": "flac",
  "audio/x-flac": "flac",
  "audio/mp4": "mp4",
  "audio/m4a": "m4a",
  "audio/x-m4a": "m4a",
  "audio/ogg": "ogg",
  "audio/x-matroska": "mkv",
  "audio/x-aac": "x-aac",
  "audio/pcm": "pcm",
  "audio/webm": "webm",
};

const VIDEO_FORMAT_BY_MEDIA_TYPE: Readonly<Record<string, string>> = {
  "video/x-matroska": "mkv",
  "video/quicktime": "mov",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/x-flv": "flv",
  "video/mpeg": "mpeg",
  "video/x-ms-wmv": "wmv",
  "video/3gpp": "3gp",
};

const DOCUMENT_FORMAT_BY_MEDIA_TYPE: Readonly<Record<string, string>> = {
  "application/pdf": "pdf",
  "text/csv": "csv",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "text/html": "html",
  "text/plain": "txt",
  "text/markdown": "md",
  "application/json": "json",
  "application/xml": "xml",
};

const IMAGE_MEDIA_TYPE_BY_FORMAT: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

const AUDIO_MEDIA_TYPE_BY_FORMAT: Readonly<Record<string, string>> = {
  mp3: "audio/mpeg",
  opus: "audio/opus",
  wav: "audio/wav",
  aac: "audio/aac",
  flac: "audio/flac",
  mp4: "audio/mp4",
  ogg: "audio/ogg",
  mkv: "audio/x-matroska",
  mka: "audio/x-matroska",
  "x-aac": "audio/x-aac",
  m4a: "audio/mp4",
  mpeg: "audio/mpeg",
  mpga: "audio/mpeg",
  pcm: "audio/pcm",
  webm: "audio/webm",
};

const VIDEO_MEDIA_TYPE_BY_FORMAT: Readonly<Record<string, string>> = {
  mkv: "video/x-matroska",
  mov: "video/quicktime",
  mp4: "video/mp4",
  webm: "video/webm",
  flv: "video/x-flv",
  mpeg: "video/mpeg",
  mpg: "video/mpeg",
  wmv: "video/x-ms-wmv",
  "3gp": "video/3gpp",
};

const DOCUMENT_MEDIA_TYPE_BY_FORMAT: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  csv: "text/csv",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  html: "text/html",
  txt: "text/plain",
  md: "text/markdown",
  json: "application/json",
  xml: "application/xml",
};

function ownValue(table: Readonly<Record<string, string>>, key: string): string | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/**
 * Which Strands block kind a canonical media type maps to.
 *
 * @internal
 */
export type StrandsMediaKind = "image" | "audio" | "video" | "document";

/**
 * Resolves the Strands block kind and format for a canonical media type.
 *
 * @param mediaType - The canonical media type (parameters tolerated).
 * @returns The kind and SDK format, or undefined when unsupported.
 * @internal
 */
export function resolveStrandsMedia(
  mediaType: string,
): { kind: StrandsMediaKind; format: string } | undefined {
  const normalized = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  const image = ownValue(IMAGE_FORMAT_BY_MEDIA_TYPE, normalized);
  if (image !== undefined) {
    return { kind: "image", format: image };
  }
  const audio = ownValue(AUDIO_FORMAT_BY_MEDIA_TYPE, normalized);
  if (audio !== undefined) {
    return { kind: "audio", format: audio };
  }
  const video = ownValue(VIDEO_FORMAT_BY_MEDIA_TYPE, normalized);
  if (video !== undefined) {
    return { kind: "video", format: video };
  }
  const document = ownValue(DOCUMENT_FORMAT_BY_MEDIA_TYPE, normalized);
  if (document !== undefined) {
    return { kind: "document", format: document };
  }
  return undefined;
}

/**
 * Resolves the canonical media type for a Strands block format.
 *
 * @param kind - The block kind (disambiguates shared formats like mp4).
 * @param format - The SDK format string.
 * @returns The media type, or undefined when unknown.
 * @internal
 */
export function mediaTypeForFormat(kind: StrandsMediaKind, format: string): string | undefined {
  const normalized = format.toLowerCase();
  switch (kind) {
    case "image":
      return ownValue(IMAGE_MEDIA_TYPE_BY_FORMAT, normalized);
    case "audio":
      return ownValue(AUDIO_MEDIA_TYPE_BY_FORMAT, normalized);
    case "video":
      return ownValue(VIDEO_MEDIA_TYPE_BY_FORMAT, normalized);
    case "document":
      return ownValue(DOCUMENT_MEDIA_TYPE_BY_FORMAT, normalized);
  }
}

/**
 * Strips a `data:` URL prefix from a base64 payload when present.
 *
 * @param data - The canonical file data.
 * @returns The bare base64 payload.
 * @internal
 */
export function stripDataUrlPrefix(data: string): string {
  if (!data.startsWith("data:")) {
    return data;
  }
  const comma = data.indexOf(",");
  return comma === -1 ? data : data.slice(comma + 1);
}

/**
 * Estimates the decoded byte length of a base64 payload.
 *
 * @param base64 - The base64 payload (no data-URL prefix).
 * @returns The approximate decoded byte count.
 * @internal
 */
export function base64ByteLength(base64: string): number {
  let padding = 0;
  if (base64.endsWith("==")) {
    padding = 2;
  } else if (base64.endsWith("=")) {
    padding = 1;
  }
  return Math.floor((base64.length * 3) / 4) - padding;
}

/**
 * A media conversion result: the Strands block payload, or the reason
 * the file cannot be represented.
 *
 * @internal
 */
export type StrandsMediaBlock =
  | { readonly kind: "image"; readonly image: StrandsImageBlockData }
  | { readonly kind: "audio"; readonly audio: StrandsAudioBlockData }
  | { readonly kind: "video"; readonly video: StrandsVideoBlockData }
  | { readonly kind: "document"; readonly document: StrandsDocumentBlockData };

/**
 * Derives a Bedrock-safe document name: the file extension is
 * stripped and remaining dots become hyphens (QA2-D49).
 */
function documentNameOf(filename: string | undefined): string {
  const base = filename ?? "document";
  const withoutExtension = base.replace(/\.[^.]+$/, "");
  const safe = withoutExtension.replaceAll(".", "-");
  return safe.length === 0 ? "document" : safe;
}

function locationMediaBlock(
  resolved: { kind: StrandsMediaKind; format: string },
  file: CanonicalFile,
  location: CanonicalFileLocation,
): StrandsMediaBlock {
  const source = locationSource(location);
  switch (resolved.kind) {
    case "image":
      return { kind: "image", image: { format: resolved.format, source } };
    case "audio":
      return { kind: "audio", audio: { format: resolved.format, source } };
    case "video":
      return { kind: "video", video: { format: resolved.format, source } };
    case "document":
      return {
        kind: "document",
        document: { name: documentNameOf(file.filename), format: resolved.format, source },
      };
  }
}

function locationSource(location: CanonicalFileLocation): {
  location: { bucket: string; key: string; region?: string };
} {
  return {
    location:
      location.region === undefined
        ? { bucket: location.bucket, key: location.key }
        : { bucket: location.bucket, key: location.key, region: location.region },
  };
}

/**
 * Converts a canonical file to a Strands media block payload. An S3
 * `location` reconstructs the Strands location source for every media
 * kind and takes precedence over `url`/`data` (the location is the
 * file's durable identity, ADR-034). Otherwise images accept hosted
 * URLs; audio, video, and documents require inline bytes (the SDK has
 * no URL source for them).
 *
 * @param file - The canonical file.
 * @returns The media block, or undefined when the file is unsupported
 * (including an unmappable media type carrying a location).
 * @internal
 */
function inlineBytesOf(file: CanonicalFile): string | undefined {
  if (file.data !== undefined) {
    return stripDataUrlPrefix(file.data);
  }
  if (file.url?.startsWith("data:") === true) {
    return stripDataUrlPrefix(file.url);
  }
  return undefined;
}

export function canonicalFileToStrandsMedia(file: CanonicalFile): StrandsMediaBlock | undefined {
  const resolved = resolveStrandsMedia(file.mediaType);
  if (resolved === undefined) {
    return undefined;
  }
  if (file.location !== undefined) {
    return locationMediaBlock(resolved, file, file.location);
  }
  const bytes = inlineBytesOf(file);
  if (resolved.kind === "image") {
    if (bytes !== undefined) {
      return { kind: "image", image: { format: resolved.format, source: { bytes } } };
    }
    if (file.url !== undefined) {
      return { kind: "image", image: { format: resolved.format, source: { url: file.url } } };
    }
    return undefined;
  }
  if (bytes === undefined) {
    return undefined;
  }
  if (resolved.kind === "audio") {
    return { kind: "audio", audio: { format: resolved.format, source: { bytes } } };
  }
  if (resolved.kind === "video") {
    return { kind: "video", video: { format: resolved.format, source: { bytes } } };
  }
  return {
    kind: "document",
    document: { name: documentNameOf(file.filename), format: resolved.format, source: { bytes } },
  };
}

/**
 * Converts a Strands media block payload back to a canonical file.
 * Media types derive only from the SDK format table
 * ({@link mediaTypeForFormat}); an unknown format yields no file and
 * no invented media type (ADR-034). S3-location sources with a known
 * format become location-bearing canonical files; with an unknown
 * format they return undefined so callers can degrade them to the
 * `strands-file-location` data channel.
 *
 * @param media - The media block payload.
 * @returns The canonical file, or undefined for unknown formats.
 * @internal
 */
export function strandsMediaToCanonicalFile(media: StrandsMediaBlock): CanonicalFile | undefined {
  const mediaType = mediaTypeForFormat(media.kind, mediaFormatOf(media));
  if (mediaType === undefined) {
    return undefined;
  }
  const source = mediaSourceOf(media);
  if ("bytes" in source) {
    return withFilename(media, { mediaType, data: source.bytes });
  }
  if ("url" in source) {
    return withFilename(media, { mediaType, url: source.url });
  }
  const location = mediaLocationOf(media);
  if (location !== undefined) {
    return withFilename(media, { mediaType, location });
  }
  return undefined;
}

/**
 * The SDK format string of a media block payload.
 *
 * @param media - The media block payload.
 * @returns The format string.
 * @internal
 */
export function mediaFormatOf(media: StrandsMediaBlock): string {
  switch (media.kind) {
    case "image":
      return media.image.format;
    case "audio":
      return media.audio.format;
    case "video":
      return media.video.format;
    case "document":
      return media.document.format;
  }
}

function mediaSourceOf(media: StrandsMediaBlock): StrandsImageBlockData["source"] {
  switch (media.kind) {
    case "image":
      return media.image.source;
    case "audio":
      return media.audio.source;
    case "video":
      return media.video.source;
    case "document":
      return media.document.source;
  }
}

/**
 * The canonical S3 location of a media block payload, when its source
 * is an S3 location.
 *
 * @param media - The media block payload.
 * @returns The canonical file location, or undefined.
 * @internal
 */
export function mediaLocationOf(media: StrandsMediaBlock): CanonicalFileLocation | undefined {
  const source = mediaSourceOf(media);
  if (!("location" in source)) {
    return undefined;
  }
  const location = source.location;
  return location.region === undefined
    ? { kind: "s3", bucket: location.bucket, key: location.key }
    : { kind: "s3", bucket: location.bucket, key: location.key, region: location.region };
}

function withFilename(media: StrandsMediaBlock, file: CanonicalFile): CanonicalFile {
  if (media.kind !== "document") {
    return file;
  }
  return { ...file, filename: media.document.name };
}
