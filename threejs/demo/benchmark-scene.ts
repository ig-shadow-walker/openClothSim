import type { SkinContact } from '../src/index.ts'
import type { Motion } from './character.ts'

/** What the benchmarks time, in three.js and in Unity: five seconds of each motion, at 60 frames a second. */
export const MOTIONS_TIMED: Motion[] = ['Walk', 'High knees', 'Hands on dress', 'Spin']
export const FRAMES = 300
export const RATE = 60
/** One round each: the most handles the dress may have, and how it meets the skin. */
export const ROUNDS: Array<{ handles: number; skin: SkinContact }> = [
  { handles: 160, skin: 'full' },
  { handles: 320, skin: 'full' },
  { handles: 640, skin: 'full' },
  { handles: 640, skin: 'light' },
  { handles: 640, skin: 'off' },
]
/** The settings by their numbers in the scene's file, which are Unity's. */
export const SKINS: SkinContact[] = ['full', 'light', 'off']
