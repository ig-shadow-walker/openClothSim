import type { Motion } from './character.ts'

/** What the benchmarks time, in three.js and in Unity: five seconds of each motion, at 60 frames a second. */
export const MOTIONS_TIMED: Motion[] = ['Walk', 'High knees', 'Hands on dress', 'Spin']
export const FRAMES = 300
export const RATE = 60
/** The most handles the dress may have. */
export const HANDLES = [160, 320, 640]
