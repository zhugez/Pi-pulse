// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.
//
// Capacity flag precedence adapted from Gemini-API (https://github.com/HanaokaYuzu/Gemini-API)
// Copyright (c) 2024 HanaokaYuzu
// Licensed under the MIT License.

import type { WebModel } from './models.js';
import { GeminiWebError } from './types.js';

function collectModelRecords(value: unknown, records: unknown[][], depth = 0): void {
  if (depth > 16 || !Array.isArray(value)) return;
  if (value.length >= 2) {
    const marker = value[0];
    const rpcId = value[1];
    if ((marker === 'wrb.fr' || marker === 'er') && rpcId === 'otAQ7b') {
      records.push(value);
      return;
    }
  }
  for (const item of value) {
    collectModelRecords(item, records, depth + 1);
  }
}

function computeCapacity(tierVal: unknown, capVal: unknown): { capacity: number; capacityField: 12 | 13 } {
  const tiers = Array.isArray(tierVal) ? tierVal : [];
  const caps = Array.isArray(capVal) ? capVal : [];

  const has = (flags: unknown[], want: number): boolean => {
    return flags.some((f) => {
      const n = typeof f === 'number' ? f : Number(f);
      return Number.isInteger(n) && n === want;
    });
  };

  if (has(tiers, 21)) {
    return { capacity: 1, capacityField: 13 };
  }
  if (has(tiers, 22)) {
    return { capacity: 2, capacityField: 13 };
  }
  if (has(caps, 115)) {
    return { capacity: 4, capacityField: 12 };
  }
  if (has(tiers, 16) || has(caps, 106)) {
    return { capacity: 3, capacityField: 12 };
  }
  if (has(tiers, 8) || has(caps, 19)) {
    return { capacity: 2, capacityField: 12 };
  }
  return { capacity: 1, capacityField: 12 };
}

function sanitizeDisplayName(raw: string): string {
  // Remove control characters (0x00-0x1F, 0x7F)
  return raw.replace(/[\x00-\x1F\x7F]/g, '').trim();
}

export function parseModelCatalog(frames: readonly unknown[]): WebModel[] {
  const records: unknown[][] = [];
  collectModelRecords(frames, records);

  if (records.length === 0) {
    throw new GeminiWebError('model');
  }

  const models: WebModel[] = [];
  const seen = new Set<string>();

  for (const record of records) {
    const reject = Array.isArray(record[5]) ? record[5] : undefined;
    if (reject && typeof reject[0] === 'number' && reject[0] !== 0) {
      throw new GeminiWebError('auth');
    }

    let status: unknown[];
    const rawStatusVal = record[2];
    if (typeof rawStatusVal === 'string') {
      try {
        status = JSON.parse(rawStatusVal);
      } catch {
        throw new GeminiWebError('protocol');
      }
    } else if (Array.isArray(rawStatusVal)) {
      status = rawStatusVal;
    } else {
      throw new GeminiWebError('protocol');
    }

    if (!Array.isArray(status)) {
      throw new GeminiWebError('protocol');
    }

    const rawStatus = status[14];
    if (rawStatus !== undefined && rawStatus !== null) {
      const code = typeof rawStatus === 'number' ? rawStatus : Number(rawStatus);
      if (!Number.isInteger(code) || code !== 1000) {
        throw new GeminiWebError('auth');
      }
    }

    const { capacity, capacityField } = computeCapacity(status[16], status[17]);
    const entries = Array.isArray(status[15]) ? status[15] : [];

    for (const entry of entries) {
      if (!Array.isArray(entry)) continue;

      const rawId = entry[0];
      if (typeof rawId !== 'string') continue;
      const modelId = rawId.trim();
      if (!modelId || seen.has(modelId)) continue;

      const rawDisplay =
        (typeof entry[11] === 'string' && entry[11]) ||
        (typeof entry[19] === 'string' && entry[19]) ||
        (typeof entry[1] === 'string' && entry[1]) ||
        modelId;
      const displayName = sanitizeDisplayName(rawDisplay) || modelId;

      const rawNumber = entry[17] ?? entry[9];
      let modelNumber = 1;
      if (rawNumber !== null && rawNumber !== undefined) {
        const num = typeof rawNumber === 'number' ? rawNumber : Number(rawNumber);
        if (!Number.isInteger(num) || num <= 0) {
          continue;
        }
        modelNumber = num;
      }

      seen.add(modelId);
      models.push({
        id: modelId,
        name: displayName,
        capacity,
        capacityField,
        modelNumber,
      });

      if (models.length >= 64) {
        break;
      }
    }
  }

  if (models.length === 0) {
    throw new GeminiWebError('model');
  }

  return models;
}
