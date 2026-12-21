/**
 * Media-block emission for the Strands dialect: assembled media blocks
 * become canonical `file` events (S3-location sources with a known
 * format carry a canonical file location, ADR-034), or persistent
 * `strands-file-location` data events when no media type can be
 * derived for an S3 source.
 *
 * @packageDocumentation
 */

import type { JsonValue } from "../core/messages.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import type { ClassifiedContentBlock } from "./classify.js";
import type { EmitDraft } from "./draft.js";
import {
  mediaFormatOf,
  mediaLocationOf,
  strandsMediaToCanonicalFile,
  type StrandsMediaBlock,
} from "./media.js";

/**
 * Extracts the media payload from a classified block, when it is one.
 *
 * @param block - The classified block.
 * @returns The media payload, or undefined.
 * @internal
 */
export function mediaBlockOf(block: ClassifiedContentBlock): StrandsMediaBlock | undefined {
  if (block.kind === "image") {
    return { kind: "image", image: block.image };
  }
  if (block.kind === "audio") {
    return { kind: "audio", audio: block.audio };
  }
  if (block.kind === "video") {
    return { kind: "video", video: block.video };
  }
  if (block.kind === "document") {
    return { kind: "document", document: block.document };
  }
  return undefined;
}

function locationToJson(media: StrandsMediaBlock): JsonValue | undefined {
  const location = mediaLocationOf(media);
  if (location === undefined) {
    return undefined;
  }
  return {
    bucket: location.bucket,
    key: location.key,
    ...(location.region === undefined ? {} : { region: location.region }),
    format: mediaFormatOf(media),
  };
}

/**
 * Emits a media block as a canonical file event, degrading S3 sources
 * with an unknown format to a persistent `strands-file-location` data
 * event (no media type is invented).
 *
 * @param media - The media payload.
 * @param emit - The canonical event sink.
 * @param onWarning - Warning sink for unrepresentable media.
 * @internal
 */
export function emitMediaBlock(
  media: StrandsMediaBlock,
  emit: EmitDraft,
  onWarning: ((warning: AdapterWarning) => void) | undefined,
): void {
  const file = strandsMediaToCanonicalFile(media);
  if (file !== undefined) {
    emit({ type: "file", file });
    return;
  }
  const locationData = locationToJson(media);
  if (locationData !== undefined) {
    onWarning?.(
      makeWarning(
        "unsupported-media-dropped",
        `Media block with unknown format "${mediaFormatOf(media)}" degraded to strands-file-location data.`,
        "file",
      ),
    );
    emit({
      type: "data",
      name: "strands-file-location",
      data: locationData,
      transient: false,
    });
    return;
  }
  onWarning?.(makeWarning("unknown-event", "Media block with unknown format ignored.", "file"));
}
