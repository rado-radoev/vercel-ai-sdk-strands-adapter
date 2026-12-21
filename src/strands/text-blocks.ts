/**
 * Text and reasoning block finalization for the Strands dialect
 * (SPEC §5.2): deltas are streaming truth, assembled blocks supply
 * block-only content and reasoning fidelity fields, and the maxTokens
 * suffix rule reconciles length-stopped text.
 *
 * @packageDocumentation
 */

import type { CanonicalCitation, JsonValue } from "../core/messages.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import type { CitationMapper } from "./citations.js";
import type { ClassifiedContentBlock } from "./classify.js";
import type { EmitDraft } from "./draft.js";
import { isRecord, normalizeBase64, readString } from "./guards.js";
import { parseStrandsCitations } from "./parse-citation.js";
import { parseReasoningProviderData } from "./parse-blocks.js";
import { emitCitationMapping } from "./text-citations.js";

/**
 * The streaming state of one text block.
 *
 * @internal
 */
export type TextBlockState = {
  kind: "text";
  blockId: string;
  text: string;
  sawDelta: boolean;
  started: boolean;
  citations: CanonicalCitation[];
  assembledText: string | undefined;
};

/**
 * The streaming state of one reasoning block.
 *
 * @internal
 */
export type ReasoningBlockState = {
  kind: "reasoning";
  blockId: string;
  baseBlockId: string;
  splits: number;
  text: string;
  sawDelta: boolean;
  started: boolean;
  signature: string | undefined;
  redactedContent: string | undefined;
  providerData: { provider: string; modelId: string; data: JsonValue } | undefined;
};

/**
 * Creates a fresh text block state.
 *
 * @param blockId - The canonical block id.
 * @returns The block state.
 * @internal
 */
export function freshTextBlock(blockId: string): TextBlockState {
  return {
    kind: "text",
    blockId,
    text: "",
    sawDelta: false,
    started: false,
    citations: [],
    assembledText: undefined,
  };
}

/**
 * Creates a fresh reasoning block state.
 *
 * @param blockId - The canonical block id.
 * @returns The block state.
 * @internal
 */
export function freshReasoningBlock(blockId: string): ReasoningBlockState {
  return {
    kind: "reasoning",
    blockId,
    baseBlockId: blockId,
    splits: 0,
    text: "",
    sawDelta: false,
    started: false,
    signature: undefined,
    redactedContent: undefined,
    providerData: undefined,
  };
}

/**
 * Options for {@link TextReasoningFinalizer}.
 *
 * @internal
 */
export type TextReasoningFinalizerOptions = {
  readonly emit: EmitDraft;
  readonly onWarning: ((warning: AdapterWarning) => void) | undefined;
  readonly citations: CitationMapper;
};

/**
 * Emits text/reasoning canonical events for tracked blocks.
 *
 * @internal
 */
function applyReasoningFidelity(block: ReasoningBlockState, delta: Record<string, unknown>): void {
  const signature = readString(delta, "signature");
  if (signature !== undefined) {
    block.signature = signature;
  }
  const redacted = normalizeBase64(delta["redactedContent"]);
  if (redacted !== undefined) {
    block.redactedContent = redacted;
  }
  const providerData = parseReasoningProviderData(delta["providerData"]);
  if (providerData !== undefined && providerData !== "invalid") {
    block.providerData = providerData;
  }
}

function splitSignedReasoningBlock(block: ReasoningBlockState): void {
  block.splits += 1;
  block.blockId = `${block.baseBlockId}-${String(block.splits)}`;
  block.text = "";
  block.sawDelta = false;
  block.started = false;
  block.signature = undefined;
  block.redactedContent = undefined;
  block.providerData = undefined;
}

export class TextReasoningFinalizer {
  readonly #emit: EmitDraft;
  readonly #onWarning: ((warning: AdapterWarning) => void) | undefined;
  readonly #citations: CitationMapper;

  /**
   * @param options - Emit sink, warning sink, and citation mapper.
   */
  constructor(options: TextReasoningFinalizerOptions) {
    this.#emit = options.emit;
    this.#onWarning = options.onWarning;
    this.#citations = options.citations;
  }

  /**
   * Appends a text delta, lazily emitting the block start.
   *
   * @param block - The text block state.
   * @param text - The delta text.
   */
  appendText(block: TextBlockState, text: string): void {
    if (text.length === 0) {
      return;
    }
    if (!block.started) {
      block.started = true;
      this.#emit({ type: "text-start", blockId: block.blockId });
    }
    block.sawDelta = true;
    block.text += text;
    this.#emit({ type: "text-delta", blockId: block.blockId, delta: text });
  }

  /**
   * Appends a reasoning delta (text and fidelity fields).
   *
   * @param block - The reasoning block state.
   * @param delta - The raw reasoning delta payload.
   */
  appendReasoning(block: ReasoningBlockState, delta: Record<string, unknown>): void {
    // Text after a signature belongs to a new reasoning block:
    // close the signed block and reopen so the signature is never
    // misattributed to later text (QA2-D35). A signature carried by
    // THIS delta signs the block including this delta's text
    // (providers send it with the block's final delta), so the
    // split check reads the signature state from before this delta.
    const hadSignature = block.signature !== undefined;
    const text = readString(delta, "text");
    if (
      text !== undefined &&
      text.length > 0 &&
      hadSignature &&
      block.started &&
      block.text.length > 0
    ) {
      this.emitReasoningEnd(block, false);
      splitSignedReasoningBlock(block);
    }
    applyReasoningFidelity(block, delta);
    if (text === undefined || text.length === 0) {
      return;
    }
    if (!block.started) {
      block.started = true;
      this.#emit({ type: "reasoning-start", blockId: block.blockId });
    }
    block.sawDelta = true;
    block.text += text;
    this.#emit({ type: "reasoning-delta", blockId: block.blockId, delta: text });
  }

  /**
   * Appends a citations delta: sources emit immediately, citations
   * attach at block end, generated content streams as text.
   *
   * @param block - The text block state.
   * @param delta - The raw citations delta payload.
   */
  appendCitations(block: TextBlockState, delta: Record<string, unknown>): void {
    for (const citation of parseStrandsCitations(delta["citations"], this.#onWarning)) {
      emitCitationMapping({ emit: this.#emit, mapper: this.#citations }, citation, block);
    }
    const rawContent: unknown = delta["content"];
    if (Array.isArray(rawContent)) {
      for (const item of rawContent) {
        if (isRecord(item)) {
          const text = readString(item, "text");
          if (text !== undefined) {
            this.appendText(block, text);
          }
        }
      }
    }
  }

  /**
   * Finalizes a text block against its assembled text.
   *
   * @param block - The text block state.
   * @param assembledText - The assembled block text.
   * @param lengthStop - True when the message stopped for length.
   */
  finalizeText(block: TextBlockState, assembledText: string, lengthStop: boolean): void {
    if (!block.sawDelta) {
      if (assembledText.length === 0 && block.citations.length === 0) {
        return;
      }
      this.#emit({ type: "text-start", blockId: block.blockId });
      if (assembledText.length > 0) {
        this.#emit({ type: "text-delta", blockId: block.blockId, delta: assembledText });
      }
      this.#emitTextEnd(block);
      return;
    }
    if (assembledText !== block.text) {
      this.#reconcileAssembledText(block, assembledText, lengthStop);
    }
    this.#emitTextEnd(block);
  }

  /**
   * Finalizes a text block without assembled content.
   *
   * @param block - The text block state.
   * @param abnormal - True for abnormal terminals.
   * @param lengthStop - True when the message stopped for length.
   */
  finalizeTextWithoutAssembled(
    block: TextBlockState,
    abnormal: boolean,
    lengthStop: boolean,
  ): void {
    if (block.assembledText !== undefined) {
      this.finalizeText(block, block.assembledText, lengthStop);
      return;
    }
    if (!block.started) {
      if (block.citations.length > 0) {
        block.started = true;
        this.#emit({ type: "text-start", blockId: block.blockId });
        this.#emitTextEnd(block);
      }
      return;
    }
    if (abnormal) {
      this.#onWarning?.(
        makeWarning(
          "text-truncated",
          "Open text block closed by an abnormal terminal.",
          "text-end",
        ),
      );
    }
    this.#emitTextEnd(block);
  }

  /**
   * Finalizes a reasoning block against its assembled form, capturing
   * fidelity fields. Assembled text reconciles exactly like text:
   * the length-stop suffix is preserved, other divergence warns and
   * streamed deltas win (QA2-D35).
   *
   * @param block - The reasoning block state.
   * @param assembled - The assembled reasoning block.
   * @param lengthStop - True when the message stopped for length.
   */
  finalizeReasoning(
    block: ReasoningBlockState,
    assembled: Extract<ClassifiedContentBlock, { kind: "reasoning" }>,
    lengthStop = false,
  ): void {
    const reasoning = assembled.reasoning;
    if (reasoning.signature !== undefined) {
      block.signature = reasoning.signature;
    }
    if (reasoning.redactedContent !== undefined) {
      block.redactedContent = reasoning.redactedContent;
    }
    if (reasoning.providerData !== undefined) {
      block.providerData = {
        provider: reasoning.providerData.provider,
        modelId: reasoning.providerData.modelId,
        data: reasoning.providerData.data,
      };
    }
    const assembledText = reasoning.text ?? "";
    if (!block.sawDelta && assembledText.length > 0) {
      if (!block.started) {
        block.started = true;
        this.#emit({ type: "reasoning-start", blockId: block.blockId });
      }
      block.sawDelta = true;
      block.text = assembledText;
      this.#emit({ type: "reasoning-delta", blockId: block.blockId, delta: assembledText });
    } else if (block.sawDelta && assembledText !== block.text) {
      this.#reconcileAssembledReasoning(block, assembledText, lengthStop);
    }
    this.emitReasoningEnd(block, false);
  }

  #reconcileAssembledReasoning(
    block: ReasoningBlockState,
    assembledText: string,
    lengthStop: boolean,
  ): void {
    if (lengthStop && assembledText.startsWith(block.text)) {
      const suffix = assembledText.slice(block.text.length);
      if (suffix.length > 0) {
        block.text = assembledText;
        this.#emit({ type: "reasoning-delta", blockId: block.blockId, delta: suffix });
      }
      return;
    }
    this.#onWarning?.(
      makeWarning(
        "assembled-text-mismatch",
        "Assembled reasoning differs from streamed deltas; streamed deltas win.",
        "reasoning-end",
      ),
    );
  }

  /**
   * Emits the reasoning end event with fidelity fields. Blocks with
   * no streamed text and no fidelity fields emit nothing (unless the
   * close is abnormal, which still closes started blocks).
   *
   * @param block - The reasoning block state.
   * @param abnormal - True for abnormal terminals.
   */
  emitReasoningEnd(block: ReasoningBlockState, abnormal: boolean): void {
    const hasFidelity =
      block.signature !== undefined ||
      block.redactedContent !== undefined ||
      block.providerData !== undefined;
    if (!block.started && !hasFidelity && !abnormal) {
      return;
    }
    if (!block.started) {
      this.#emit({ type: "reasoning-start", blockId: block.blockId });
    }
    this.#emit({
      type: "reasoning-end",
      blockId: block.blockId,
      ...(block.signature === undefined ? {} : { signature: block.signature }),
      ...(block.redactedContent === undefined ? {} : { redactedContent: block.redactedContent }),
      ...(block.providerData === undefined ? {} : { providerData: block.providerData }),
    });
  }

  /**
   * Finalizes an assembled citations block onto a text block.
   *
   * @param block - The text block state.
   * @param citationsBlock - The assembled citations block.
   */
  finalizeCitationsBlock(
    block: TextBlockState,
    citationsBlock: Extract<ClassifiedContentBlock, { kind: "citations" }>,
    lengthStop = false,
  ): void {
    for (const citation of citationsBlock.citations) {
      emitCitationMapping({ emit: this.#emit, mapper: this.#citations }, citation, block, true);
    }
    this.finalizeText(block, citationsBlock.contentText, lengthStop);
  }

  #reconcileAssembledText(block: TextBlockState, assembledText: string, lengthStop: boolean): void {
    if (lengthStop && assembledText.startsWith(block.text)) {
      const suffix = assembledText.slice(block.text.length);
      if (suffix.length > 0) {
        this.#emit({ type: "text-delta", blockId: block.blockId, delta: suffix });
      }
      return;
    }
    this.#onWarning?.(
      makeWarning(
        "assembled-text-mismatch",
        "Assembled text differs from streamed deltas; streamed deltas win.",
        "text-end",
      ),
    );
  }

  #emitTextEnd(block: TextBlockState): void {
    this.#emit({
      type: "text-end",
      blockId: block.blockId,
      ...(block.citations.length === 0 ? {} : { citations: block.citations }),
    });
  }
}
