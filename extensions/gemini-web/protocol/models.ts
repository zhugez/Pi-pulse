// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.
//
// Capacity flag precedence adapted from Gemini-API (https://github.com/HanaokaYuzu/Gemini-API)
// Copyright (c) 2024 HanaokaYuzu
// Licensed under the MIT License.

import { GeminiWebError } from './types.js';

export const PROVIDER_ID = 'gemini-web';
export const GEMINI_WEB_API = 'gemini-web';

export type WebModel = Readonly<{
  id: string;
  name: string;
  capacity: number;
  capacityField: 12 | 13;
  modelNumber: number;
}>;

export function getFriendlyModelName(model: WebModel): string {
  const rawName = model.name?.trim() || '';
  if (!rawName || !/[a-z0-9]/i.test(rawName)) {
    return `Gemini ${model.id}`;
  }
  if (/^gemini\b/i.test(rawName)) {
    return 'Gemini' + rawName.slice(6);
  }
  return `Gemini ${rawName}`;
}

export function deriveBaseModelSlug(name: string, rawId: string): string {
  const trimmed = name?.trim() || '';
  let withoutPrefix = trimmed;
  if (/^gemini\b/i.test(withoutPrefix)) {
    withoutPrefix = withoutPrefix.slice(6).trim();
  }
  const slugPart = withoutPrefix
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (!slugPart || slugPart === 'gemini') {
    const rawClean = rawId
      .toLowerCase()
      .replace(/[^a-z0-9.]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return `gemini-${rawClean || 'unknown'}`;
  }
  return `gemini-${slugPart}`;
}

export function getFriendlyModelId(model: WebModel, catalog: readonly WebModel[] = [model]): string {
  const baseSlug = deriveBaseModelSlug(model.name, model.id);
  const collisions = catalog.filter((m) => deriveBaseModelSlug(m.name, m.id) === baseSlug);
  if (collisions.length <= 1) {
    return baseSlug;
  }
  const rawClean = model.id
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const suffix = rawClean || 'dup';
  return `${baseSlug}-${suffix}`;
}

export type WebThinkingLevel = 'low' | 'medium' | 'high';

export function validateWebThinkingLevel(level?: unknown): WebThinkingLevel {
  if (level === undefined) {
    return 'low';
  }
  if (level === 'low' || level === 'medium' || level === 'high') {
    return level;
  }
  throw new GeminiWebError('unsupported');
}

export function parseWebThinkingLevel(level?: unknown): number {
  const normalized = level === '' ? undefined : typeof level === 'string' ? level.trim().toLowerCase() : level;
  const validated = validateWebThinkingLevel(normalized);
  switch (validated) {
    case 'low':
      return 1;
    case 'medium':
      return 4;
    case 'high':
      return 2;
  }
}
