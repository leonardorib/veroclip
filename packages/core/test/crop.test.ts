import { describe, expect, it } from 'vitest'
import {
  centerOfRect,
  clampCenter,
  cropWindowSize,
  fitPlacement,
  OUTPUT_SIZES,
  previewPlacement,
  resolveCrop,
  scaledOutputSize,
} from '../src/crop'

const HD = { width: 1920, height: 1080 }
const UHD = { width: 3840, height: 2160 }
const VERT = { width: 1080, height: 1920 }
const NINE_SIXTEEN = 9 / 16

function allEven(r: { x: number; y: number; w: number; h: number }) {
  return [r.x, r.y, r.w, r.h].every((v) => v % 2 === 0)
}

describe('cropWindowSize', () => {
  it('uses full height on 16:9 sources (608 px on 1080p)', () => {
    expect(cropWindowSize(HD, NINE_SIXTEEN)).toEqual({ width: 608, height: 1080 })
    expect(cropWindowSize(UHD, NINE_SIXTEEN)).toEqual({ width: 1216, height: 2160 })
  })
  it('uses full width on sources narrower than the target', () => {
    expect(cropWindowSize(VERT, 1)).toEqual({ width: 1080, height: 1080 })
    expect(cropWindowSize(VERT, NINE_SIXTEEN)).toEqual({ width: 1080, height: 1920 })
  })
  it('shrinks with zoom and clamps the zoom', () => {
    expect(cropWindowSize(HD, NINE_SIXTEEN, 2)).toEqual({ width: 304, height: 540 })
    expect(cropWindowSize(HD, NINE_SIXTEEN, 0.5)).toEqual({ width: 608, height: 1080 })
  })
  it('handles odd source sizes', () => {
    const r = cropWindowSize({ width: 1279, height: 721 }, NINE_SIXTEEN)
    expect(r.width % 2).toBe(0)
    expect(r.height % 2).toBe(0)
    expect(r.height).toBeLessThanOrEqual(720)
  })
})

describe('resolveCrop', () => {
  it('centers and stays even', () => {
    const r = resolveCrop(HD, NINE_SIXTEEN, { cx: 0.5, cy: 0.5 })
    expect(r).toEqual({ x: 656, y: 0, w: 608, h: 1080 })
    expect(allEven(r)).toBe(true)
  })
  it('clamps at the frame edges', () => {
    expect(resolveCrop(HD, NINE_SIXTEEN, { cx: 0, cy: 0.5 }).x).toBe(0)
    expect(resolveCrop(HD, NINE_SIXTEEN, { cx: 1, cy: 0.5 }).x).toBe(1920 - 608)
  })
  it('keeps every value even across many positions', () => {
    for (let i = 0; i <= 100; i++) {
      for (const zoom of [1, 1.37, 2.5]) {
        const r = resolveCrop({ width: 1918, height: 1078 }, NINE_SIXTEEN, {
          cx: i / 100,
          cy: 0.3,
          zoom,
        })
        expect(allEven(r)).toBe(true)
        expect(r.x + r.w).toBeLessThanOrEqual(1918)
        expect(r.y + r.h).toBeLessThanOrEqual(1078)
      }
    }
  })
  it('round-trips through centerOfRect and clampCenter', () => {
    const c = { cx: 0.68, cy: 0.5, zoom: 1 }
    const r = resolveCrop(HD, NINE_SIXTEEN, c)
    expect(resolveCrop(HD, NINE_SIXTEEN, centerOfRect(HD, r))).toEqual(r)
    const clamped = clampCenter(HD, NINE_SIXTEEN, { cx: 0.99, cy: 0.5 })
    expect(clamped.cx).toBeCloseTo((1920 - 304) / 1920, 6)
  })
})

describe('preview placement', () => {
  it('maps the crop rectangle to percentages of the panel', () => {
    const rect = resolveCrop(HD, NINE_SIXTEEN, { cx: 0.5, cy: 0.5 })
    const p = previewPlacement(HD, rect)
    expect(p.heightPct).toBeCloseTo(100)
    expect(p.widthPct).toBeCloseTo((1920 / 608) * 100)
    expect(p.leftPct).toBeCloseTo((-656 / 608) * 100)
    expect(p.topPct).toBeCloseTo(0)
  })
  it('places a fit layout centered', () => {
    expect(fitPlacement(HD, OUTPUT_SIZES['9:16'])).toEqual({ x: 0, y: 656, w: 1080, h: 608 })
  })
  it('scales output sizes for quality presets', () => {
    expect(scaledOutputSize('9:16', 2 / 3)).toEqual({ width: 720, height: 1280 })
  })
})
