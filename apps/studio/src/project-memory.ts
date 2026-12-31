import type { ProjectMemory } from './bridge'

export const NOTE_LIMIT = 1000
export const PHRASE_LIMIT = 8
export const PHRASE_LENGTH = 160

const invalid = (value: string) => /[\u0000-\u0008\u000b-\u001f\u007f\uD800-\uDFFF]/u.test(value)
export function validateMemory(input: ProjectMemory): ProjectMemory {
  if (!input || typeof input.notes !== 'string' || !Array.isArray(input.protectedPhrases))
    throw Error('Invalid project memory.')
  const { notes, protectedPhrases } = input
  if (notes.length > NOTE_LIMIT)
    throw Error(`Use up to ${NOTE_LIMIT} characters for writing notes.`)
  if (invalid(notes)) throw Error('Remove control characters from the notes.')
  if (protectedPhrases.length > PHRASE_LIMIT) throw Error(`Protect up to ${PHRASE_LIMIT} phrases.`)
  for (const phrase of protectedPhrases) {
    if (
      typeof phrase !== 'string' ||
      !phrase.trim() ||
      invalid(phrase) ||
      /[\n\u2028\u2029]/.test(phrase) ||
      phrase.length > PHRASE_LENGTH
    )
      throw Error(`Each phrase needs one line of up to ${PHRASE_LENGTH} characters.`)
  }
  return {
    notes: notes.trim(),
    protectedPhrases: [...new Set(protectedPhrases.map((s) => s.trim()))],
  }
}

export const hasMemory = (memory: ProjectMemory) =>
  !!memory.notes || memory.protectedPhrases.length > 0
