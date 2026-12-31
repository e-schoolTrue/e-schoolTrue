import { describe, it, expect } from 'vitest'
import { normalizeRotation, rotatedSize, coverScale, clampOffsets, outputSize, aspectRatio } from '../photoEditor'

describe('photoEditor geometry', () => {
  it('normalise la rotation sur 0/90/180/270', () => {
    expect(normalizeRotation(90)).toBe(90)
    expect(normalizeRotation(360)).toBe(0)
    expect(normalizeRotation(-90)).toBe(270)
    expect(normalizeRotation(450)).toBe(90)
  })

  it('échange largeur/hauteur à 90° et 270°', () => {
    expect(rotatedSize(1200, 800, 0)).toEqual({ width: 1200, height: 800 })
    expect(rotatedSize(1200, 800, 90)).toEqual({ width: 800, height: 1200 })
    expect(rotatedSize(1200, 800, 270)).toEqual({ width: 800, height: 1200 })
  })

  it('coverScale remplit le cadre portrait 3:4 avec une image large', () => {
    const frame = { width: 300, height: 400 }
    const s = coverScale({ width: 1200, height: 800 }, frame, 0)
    expect(s).toBeCloseTo(0.5)
    expect(1200 * s).toBeGreaterThanOrEqual(frame.width)
    expect(800 * s).toBeGreaterThanOrEqual(frame.height)
  })

  it('coverScale après rotation 90°', () => {
    const frame = { width: 300, height: 400 }
    const s = coverScale({ width: 1200, height: 800 }, frame, 90)
    expect(s).toBeCloseTo(300 / 800)
    expect(800 * s).toBeGreaterThanOrEqual(frame.width)
    expect(1200 * s).toBeGreaterThanOrEqual(frame.height)
  })

  it('clampOffsets garde le cadre couvert (zoom 1 et zoom 2)', () => {
    const img = { width: 1200, height: 800 }
    const frame = { width: 300, height: 500 }
    // zoom 1 : cover 300x500 => scale 0.625 => (750-300)/2 = 225 en X, 0 en Y
    expect(clampOffsets(999, 999, img, frame, 0, 1)).toEqual({ offsetX: 225, offsetY: 0 })
    expect(clampOffsets(-999, -999, img, frame, 0, 1)).toEqual({ offsetX: -225, offsetY: -0 })
    // zoom 2 : scale 1.25 => X = (1500-300)/2 = 600, Y = (1000-500)/2 = 250
    expect(clampOffsets(999, -999, img, frame, 0, 2)).toEqual({ offsetX: 600, offsetY: -250 })
  })

  it('sorties JPEG : carré 500x500, portrait 3:4 max 500', () => {
    expect(outputSize('square')).toEqual({ width: 500, height: 500 })
    expect(outputSize('portrait')).toEqual({ width: 375, height: 500 })
    expect(outputSize('portrait', 400)).toEqual({ width: 300, height: 400 })
    expect(aspectRatio('portrait')).toBeCloseTo(0.75)
    expect(aspectRatio('square')).toBe(1)
  })
})
