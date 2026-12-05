/**
 * The clip editor (design.md §4) on a seeded project made from the fixture video: the
 * preview draws, a Trim click and a crop drag autosave to the project, undo writes the
 * previous layout back, and a second of playback runs without errors. Also the Clips
 * screen's card menu (duplicate, delete), on the same seeded project.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { seedProjects, VIDEO_PROJECT_ID } from './fixtures'
import { bridge, invoke, launchApp, navigate } from './launch'

interface SavedClip {
  id: string
  ranges: [number, number][]
}
interface EditorDataView {
  layout: { segments: { crops: { cx: number; cy: number }[] }[] }
}

/** Non-black pixels of the preview canvas (it's black until a frame is drawn). */
async function drawnPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    const px = window.__veroclipEditor?.canvasPixels()
    if (!px) return 0
    const bin = atob(px.rgba)
    let n = 0
    for (let i = 0; i < bin.length; i += 16) {
      if (bin.charCodeAt(i) + bin.charCodeAt(i + 1) + bin.charCodeAt(i + 2) > 60) n++
    }
    return n
  })
}

async function waitSaved(page: Page): Promise<void> {
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-status', 'saved', {
    timeout: 5000,
  })
  await page.evaluate(() => window.__veroclipEditor?.flush())
}

test('edit a clip: trim, reframe, undo and play, with autosave', async () => {
  const launched = await launchApp({ seed: seedProjects })
  const errors: string[] = []
  try {
    const { page, app } = launched
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text())
    })
    page.on('pageerror', (e) => errors.push(e.message))
    await invoke(page, 'settings:update', { firstRunDone: true, uiLanguage: 'en' })
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 860),
    )
    await navigate(page, `/projects/${VIDEO_PROJECT_ID}/clips/clip-0001`)
    await expect(page.getByTestId('screen-editor')).toBeVisible()
    await expect.poll(() => drawnPixels(page), { timeout: 10_000 }).toBeGreaterThan(1000)
    // The editor is dark even when the app follows a light OS theme.
    expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(
      true,
    )

    // Trim: remove the second kept sentence; the clip gets a cut (two ranges).
    await page.getByTestId('tool-trim').click()
    const kept = page.locator('[data-testid="trim-sentence"][data-state="kept"]')
    expect(await kept.count()).toBeGreaterThan(3)
    await kept.nth(1).getByTestId('trim-sentence-toggle').click()
    await expect(page.locator('[data-testid="trim-sentence"][data-state="removed"]')).toHaveCount(1)
    await waitSaved(page)
    const savedRanges = async () =>
      (
        await bridge<{ clips: SavedClip[] }>(page, 'projects:clips', { id: VIDEO_PROJECT_ID })
      ).clips.find((c) => c.id === 'clip-0001')!.ranges
    const saved = { ranges: await savedRanges() }
    expect(saved.ranges).toHaveLength(2)
    expect(saved.ranges[0]![0]).toBeCloseTo(5.8)

    // Reframe: drag the crop of the first segment to the right.
    await page.getByTestId('tool-reframe').click()
    const rect = page.getByTestId('crop-rect-0')
    await expect(rect).toBeVisible()
    const box = (await rect.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    for (let i = 1; i <= 6; i++) {
      await page.mouse.move(box.x + box.width / 2 + i * 8, box.y + box.height / 2)
    }
    await page.mouse.up()
    await waitSaved(page)
    const savedCx = async () =>
      (
        await bridge<EditorDataView>(page, 'clips:editorData', {
          projectId: VIDEO_PROJECT_ID,
          clipId: 'clip-0001',
        })
      ).layout.segments[0]!.crops[0]!.cx
    expect(await savedCx()).toBeGreaterThan(0.4)

    // Undo the drag (one step for the whole drag): the saved crop goes back.
    await page.getByTestId('undo').click()
    await waitSaved(page)
    expect(await savedCx()).toBeCloseTo(0.36, 5)
    // And the trim is still there.
    expect(await savedRanges()).toHaveLength(2)

    // Play a second of video.
    const t0 = await page.evaluate(() => window.__veroclipEditor!.outputTime())
    // (The controls under the preview are hidden while the timeline's toolbar shows them.)
    const playButton = page.locator('[data-testid="play-toggle"]:visible')
    await playButton.click()
    await expect
      .poll(() => page.evaluate(() => window.__veroclipEditor!.outputTime()), { timeout: 8000 })
      .toBeGreaterThan(t0 + 1)
    await playButton.click()
    expect(await drawnPixels(page)).toBeGreaterThan(1000)

    // Keyboard: S splits the segment at the playhead, Cmd/Ctrl+Z undoes it.
    const segments = page.getByTestId('timeline-segment')
    const before = await segments.count()
    await page.locator('body').click({ position: { x: 5, y: 300 } })
    await page.keyboard.press('s')
    await expect(segments).toHaveCount(before + 1)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(segments).toHaveCount(before)
    // Space plays and pauses.
    await page.keyboard.press(' ')
    await expect(page.locator('[data-testid="play-toggle"]:visible')).toHaveAttribute(
      'aria-label',
      'Pause',
    )
    await page.keyboard.press(' ')

    // The clip switcher opens another clip (the edits above were saved on the way).
    await page.getByTestId('clip-switcher').click()
    await page.getByRole('menuitemradio').nth(1).click()
    await expect(page.getByText('Two minutes a day is enough').first()).toBeVisible()
    await expect.poll(() => drawnPixels(page), { timeout: 10_000 }).toBeGreaterThan(1000)
    expect(errors).toEqual([])
  } finally {
    await launched.close()
  }
})

test('changing Focus re-plans the clip at once, with the focus’s face detector (D-026)', async () => {
  test.setTimeout(120_000)
  const launched = await launchApp({ seed: seedProjects })
  const errors: string[] = []
  try {
    const { page, app, dataDir } = launched
    page.on('pageerror', (e) => errors.push(e.message))
    await invoke(page, 'settings:update', { firstRunDone: true, uiLanguage: 'en' })
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 860),
    )
    await navigate(page, `/projects/${VIDEO_PROJECT_ID}/clips/clip-0001`)
    await expect(page.getByTestId('screen-editor')).toBeVisible()
    await page.getByTestId('tool-reframe').click()
    const focus = page.getByTestId('reframe-focus')
    const facesFile = path.join(dataDir, 'Projects', VIDEO_PROJECT_ID, 'faces', 'clip-0001.json')
    const faces = () =>
      JSON.parse(fs.readFileSync(facesFile, 'utf8')) as { detector: string; fps: number }
    const savedFocus = async () =>
      (
        await bridge<{ layout: { focus: string } }>(page, 'clips:editorData', {
          projectId: VIDEO_PROJECT_ID,
          clipId: 'clip-0001',
        })
      ).layout.focus

    // MediaPipe needs WebGL. GitHub's runners have no GPU and so no WebGL: there, Speaker
    // must say why it can't run and leave the clip as it was.
    const webgl = await page.evaluate(() => {
      const canvas = new OffscreenCanvas(1, 1)
      return (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) !== null
    })

    // Speaker: the clip is analyzed by MediaPipe (10 fps) right away, then re-planned.
    await focus.getByText('Speaker').click()
    await expect(focus.getByText('Speaker')).toHaveAttribute('data-state', 'on')
    await expect(page.getByTestId('reframe-replanning')).toBeHidden({ timeout: 90_000 })
    if (!webgl) {
      await expect(page.getByTestId('reframe-replan-failed')).toHaveAttribute(
        'data-reason',
        'speakerNeedsGraphics',
      )
      await expect(page.getByTestId('reframe-replan-failed')).toContainText(
        'needs graphics acceleration',
      )
      await expect(focus.getByText('Everyone')).toHaveAttribute('data-state', 'on')
      expect(await savedFocus()).toBe('everyone')
      expect(errors).toEqual([])
      return
    }
    await expect(page.getByTestId('reframe-replan-failed')).toHaveCount(0)
    expect(faces()).toMatchObject({ detector: 'mediapipe', fps: 10 })
    await waitSaved(page)
    expect(await savedFocus()).toBe('speaker')

    // Back to Everyone: YuNet (3 fps), and the toggle follows.
    await focus.getByText('Everyone').click()
    await expect(page.getByTestId('reframe-replanning')).toBeHidden({ timeout: 90_000 })
    await expect(focus.getByText('Everyone')).toHaveAttribute('data-state', 'on')
    expect(faces()).toMatchObject({ detector: 'yunet', fps: 3 })
    await waitSaved(page)
    expect(await savedFocus()).toBe('everyone')
    // One undo step brings Speaker back.
    await page.getByTestId('undo').click()
    await expect(focus.getByText('Speaker')).toHaveAttribute('data-state', 'on')
    expect(errors).toEqual([])
  } finally {
    await launched.close()
  }
})

test('a re-frame that takes too long on this computer says so and changes nothing', async () => {
  // A 1 ms limit: loading the face detector alone takes longer.
  const launched = await launchApp({ seed: seedProjects, env: { VEROCLIP_FACE_BUDGET_MS: '1' } })
  const errors: string[] = []
  try {
    const { page, app } = launched
    page.on('pageerror', (e) => errors.push(e.message))
    await invoke(page, 'settings:update', { firstRunDone: true, uiLanguage: 'en' })
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 860),
    )
    await navigate(page, `/projects/${VIDEO_PROJECT_ID}/clips/clip-0001`)
    await expect(page.getByTestId('screen-editor')).toBeVisible()
    await page.getByTestId('tool-reframe').click()
    // The seeded project has no face data, so this re-plan analyzes the clip (YuNet).
    const allowed = page.getByTestId('reframe-allowed')
    await allowed.getByText('Fit', { exact: true }).click()
    const failed = page.getByTestId('reframe-replan-failed')
    await expect(failed).toHaveAttribute('data-reason', 'faceAnalysisTooSlow', { timeout: 30_000 })
    await expect(failed).toContainText('took too long on this computer')
    // Nothing changed: all three layouts are still allowed.
    await expect(allowed.getByText('Fit', { exact: true })).toHaveAttribute('data-state', 'on')
    const saved = await bridge<{ layout: { allowed: string[] } }>(page, 'clips:editorData', {
      projectId: VIDEO_PROJECT_ID,
      clipId: 'clip-0001',
    })
    expect(saved.layout.allowed).toEqual(['single', 'split', 'fit'])
    expect(errors).toEqual([])
  } finally {
    await launched.close()
  }
})

test('drag the captions on the preview to move them, as one undo step', async () => {
  const launched = await launchApp({ seed: seedProjects })
  try {
    const { page, app } = launched
    await invoke(page, 'settings:update', { firstRunDone: true, uiLanguage: 'en' })
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 860),
    )
    await navigate(page, `/projects/${VIDEO_PROJECT_ID}/clips/clip-0001`)
    await expect.poll(() => drawnPixels(page), { timeout: 10_000 }).toBeGreaterThan(1000)
    await page.evaluate(() => window.__veroclipEditor!.seekOutput(1))
    const box = page.getByTestId('caption-box')
    await expect(box).toBeVisible()
    await expect(box).toHaveAttribute('data-selected', 'false')
    const savedStyle = async () =>
      (
        await bridge<{ clips: (SavedClip & { captions?: { style: Record<string, number> } })[] }>(
          page,
          'projects:clips',
          { id: VIDEO_PROJECT_ID },
        )
      ).clips.find((c) => c.id === 'clip-0001')!.captions?.style ?? {}
    const center = async () => {
      const b = (await box.boundingBox())!
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    }

    // Drag it up, a little off center: it snaps to the center (with a guide) and moves up.
    const c0 = await center()
    await page.mouse.move(c0.x, c0.y)
    await page.mouse.down()
    for (let i = 1; i <= 6; i++) await page.mouse.move(c0.x + 2, c0.y - i * 25)
    await expect(page.getByTestId('caption-snap-guide')).toBeVisible()
    await page.mouse.up()
    await expect(page.getByTestId('caption-snap-guide')).toHaveCount(0)
    await expect(box).toHaveAttribute('data-selected', 'true')
    await waitSaved(page)
    const up = await savedStyle()
    expect(up.positionX).toBe(50)
    expect(up.position).toBeLessThan(60)
    const c1 = await center()
    expect(c1.y).toBeLessThan(c0.y - 100)
    expect(c1.x).toBeCloseTo(c0.x, 0)

    // Then to the left; the box follows.
    await page.mouse.move(c1.x, c1.y)
    await page.mouse.down()
    for (let i = 1; i <= 4; i++) await page.mouse.move(c1.x - i * 15, c1.y)
    await page.mouse.up()
    await waitSaved(page)
    expect((await savedStyle()).positionX).toBeLessThan(45)
    expect((await center()).x).toBeLessThan(c1.x - 20)

    // A press elsewhere drops the selection; undo takes back the last drag only.
    await page.mouse.click(5, 300)
    await expect(box).toHaveAttribute('data-selected', 'false')
    await page.getByTestId('undo').click()
    await waitSaved(page)
    expect(await savedStyle()).toMatchObject({ positionX: 50, position: up.position })

    // Arrow keys nudge it once it's focused; Escape drops the selection.
    await box.focus()
    await page.keyboard.press('ArrowDown')
    await waitSaved(page)
    expect((await savedStyle()).position).toBeCloseTo(up.position! + 1, 0)
    await page.keyboard.press('Escape')
    await expect(box).toHaveAttribute('data-selected', 'false')
  } finally {
    await launched.close()
  }
})

test('the clip card menu duplicates and deletes a clip', async () => {
  const launched = await launchApp({ seed: seedProjects })
  try {
    const { page } = launched
    await invoke(page, 'settings:update', { firstRunDone: true, uiLanguage: 'en' })
    await navigate(page, `/projects/${VIDEO_PROJECT_ID}`)
    const rows = page.getByTestId('clip-row')
    await expect(rows).toHaveCount(3)

    // Duplicate #1: the copy ranks right after it, with its own title.
    await rows.first().getByTestId('clip-more').click()
    await page.getByTestId('clip-duplicate').click()
    await expect(rows).toHaveCount(4)
    await expect(rows.nth(1).getByRole('heading')).toHaveText(
      'Success is not one big decision (copy)',
    )
    const saved = await bridge<{ clips: SavedClip[] }>(page, 'projects:clips', {
      id: VIDEO_PROJECT_ID,
    })
    expect(saved.clips.find((c) => c.id === 'clip-0001-copy')?.ranges).toEqual([[5.8, 21.2]])

    // Delete the copy, after confirming.
    await rows.nth(1).getByTestId('clip-more').click()
    await page.getByTestId('clip-delete').click()
    await expect(page.getByRole('alertdialog')).toContainText('(copy)')
    await page.getByTestId('clip-delete-confirm').click()
    await expect(rows).toHaveCount(3)
    await expect(page.getByRole('heading', { name: '3 clips' })).toBeVisible()
  } finally {
    await launched.close()
  }
})

test('the clip transcript shows more on request, only when it is cut', async () => {
  const launched = await launchApp({ seed: seedProjects })
  try {
    const { page, app } = launched
    await invoke(page, 'settings:update', { firstRunDone: true, uiLanguage: 'en' })
    const resize = (w: number) =>
      app.evaluate(
        ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]?.setContentSize(width, 900),
        w,
      )
    await resize(1280)
    await navigate(page, `/projects/${VIDEO_PROJECT_ID}`)
    const rows = page.getByTestId('clip-row')
    await expect(rows).toHaveCount(3)
    const row = rows.first()
    const text = row.getByTestId('clip-transcript')
    const toggle = row.getByTestId('clip-transcript-toggle')
    const clipped = () => text.evaluate((e) => e.scrollHeight > e.clientHeight + 1)

    // Wide: the short transcript fits, so there's nothing to expand.
    await expect(text).toBeVisible()
    await expect(toggle).toHaveCount(0)
    expect(await clipped()).toBe(false)

    // Narrow: the text column stacks under the preview and the transcript is cut.
    await resize(400)
    await expect(toggle).toHaveText('Show more')
    expect(await clipped()).toBe(true)
    await toggle.click()
    await expect(toggle).toHaveText('Show less')
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(await clipped()).toBe(false)
    await toggle.click()
    await expect(toggle).toHaveText('Show more')
    expect(await clipped()).toBe(true)
  } finally {
    await launched.close()
  }
})

test('clip card previews: play/pause with sound, a shared mute, one card at a time', async () => {
  const launched = await launchApp({ seed: seedProjects })
  try {
    const { page, app } = launched
    await invoke(page, 'settings:update', { firstRunDone: true, uiLanguage: 'en' })
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 1400),
    )
    await navigate(page, `/projects/${VIDEO_PROJECT_ID}`)
    const rows = page.getByTestId('clip-row')
    await expect(rows).toHaveCount(3)
    const state = (i: number) =>
      rows
        .nth(i)
        .locator('[data-testid="clip-preview"] video')
        .evaluate((v: HTMLVideoElement) => ({ muted: v.muted, playing: !v.paused }))

    // Hovering doesn't play.
    await rows.nth(0).getByTestId('clip-preview').hover()
    await page.waitForTimeout(300)
    expect(await state(0)).toEqual({ muted: false, playing: false })

    // A click plays with sound, and it keeps playing when the mouse leaves.
    await rows.nth(0).getByTestId('clip-preview-play').click()
    await expect.poll(() => state(0)).toEqual({ muted: false, playing: true })
    await page.mouse.move(5, 5)
    await page.waitForTimeout(300)
    expect(await state(0)).toEqual({ muted: false, playing: true })

    // How to pause shows: a pause icon when the mouse moves over the playing clip, gone
    // after the mouse rests or leaves; a pointer cursor; a progress line that moves.
    const card = rows.nth(0)
    // (The icon's state, not its animated opacity: a test window in the background may
    // not run CSS transitions.)
    const icon = card.getByTestId('clip-preview-icon')
    await expect(icon).toHaveAttribute('data-visible', 'false')
    const box = (await card.getByTestId('clip-preview').boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3, { steps: 3 })
    await expect(icon).toHaveAttribute('data-visible', 'true')
    await expect(icon).toHaveAttribute('data-visible', 'false', { timeout: 5000 })
    expect(
      await card.getByTestId('clip-preview-play').evaluate((e) => getComputedStyle(e).cursor),
    ).toBe('pointer')
    const progress = () =>
      card
        .getByTestId('clip-preview-progress')
        .evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).a)
    const p0 = await progress()
    await expect.poll(progress, { timeout: 10_000 }).toBeGreaterThan(p0)
    await page.mouse.move(5, 5)

    // The speaker button mutes it, without stopping it.
    await rows.nth(0).getByTestId('clip-preview-mute').click()
    await expect.poll(() => state(0)).toEqual({ muted: true, playing: true })

    // Playing another card pauses the first; the mute carries over.
    await rows.nth(1).getByTestId('clip-preview-play').click()
    await expect.poll(() => state(1)).toEqual({ muted: true, playing: true })
    await expect.poll(() => state(0)).toEqual({ muted: true, playing: false })
    await rows.nth(1).getByTestId('clip-preview-mute').click()
    await expect.poll(() => state(1)).toEqual({ muted: false, playing: true })

    // A second click pauses it.
    await rows.nth(1).getByTestId('clip-preview-play').click()
    await expect.poll(() => state(1)).toEqual({ muted: false, playing: false })
  } finally {
    await launched.close()
  }
})

test('clip cards show the captions the export burns in, the first one before playing', async () => {
  const launched = await launchApp({ seed: seedProjects })
  try {
    const { page, app } = launched
    await invoke(page, 'settings:update', { firstRunDone: true, uiLanguage: 'en' })
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 1400),
    )
    // The third clip (by score) has its captions turned off.
    await invoke(page, 'clips:update', {
      projectId: VIDEO_PROJECT_ID,
      clipId: 'clip-0003',
      patch: { captions: { enabled: false, templateId: 'karaoke', style: {}, textEdits: {} } },
    })
    await navigate(page, `/projects/${VIDEO_PROJECT_ID}`)
    const rows = page.getByTestId('clip-row')
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0).getByTestId('caption-overlay-canvas')).toHaveCount(1)
    await expect(rows.nth(2).getByTestId('caption-overlay-canvas')).toHaveCount(0)

    /** Pixels that differ between two screenshots (PNG). */
    const differing = (a: Buffer, b: Buffer) =>
      app.evaluate(
        ({ nativeImage }, { a, b }) => {
          const x = nativeImage.createFromBuffer(Buffer.from(a, 'base64')).toBitmap()
          const y = nativeImage.createFromBuffer(Buffer.from(b, 'base64')).toBitmap()
          let n = 0
          for (let p = 0; p < x.length; p += 4) {
            const d =
              Math.abs(x[p]! - y[p]!) +
              Math.abs(x[p + 1]! - y[p + 1]!) +
              Math.abs(x[p + 2]! - y[p + 2]!)
            if (d > 48) n++
          }
          return n
        },
        { a: a.toString('base64'), b: b.toString('base64') },
      )
    /**
     * Pixels the caption layer draws on a paused card: once the card is still (two shots
     * alike), a shot with the layer hidden is compared with one with it shown.
     */
    const captionPixels = async (i: number) => {
      const card = rows.nth(i).getByTestId('clip-preview')
      const shot = () => card.screenshot({ animations: 'disabled' })
      const layer = (opacity: string) =>
        card.evaluate((el, o) => {
          for (const c of el.querySelectorAll<HTMLElement>(
            '[data-testid="caption-overlay-canvas"]',
          ))
            c.style.opacity = o
        }, opacity)
      let shown = await shot()
      await expect
        .poll(async () => {
          const next = await shot()
          const moved = await differing(shown, next)
          shown = next
          return moved
        })
        .toBe(0)
      await layer('0')
      const hidden = await shot()
      await layer('')
      return differing(shown, hidden)
    }
    // The second clip starts 0.16 s before its first word, like the clip finder's clips.
    // Paused at its start, its card still shows the first caption.
    await expect.poll(() => captionPixels(1), { timeout: 10_000 }).toBeGreaterThan(300)
  } finally {
    await launched.close()
  }
})

test('playback crosses a cut that falls between preview frames, seeking once', async () => {
  const launched = await launchApp({ seed: seedProjects })
  try {
    const { page } = launched
    await invoke(page, 'settings:update', { firstRunDone: true, uiLanguage: 'en' })
    // The fixture's preview copy has a frame every 1/15 s: 10.03 s falls between two, so
    // the frame shown after the jump begins before the kept range. That used to read as
    // "before the clip" and seek again on every frame: a frozen picture, a buzz of audio.
    await invoke(page, 'clips:update', {
      projectId: VIDEO_PROJECT_ID,
      clipId: 'clip-0001',
      patch: {
        ranges: [
          [5.8, 8],
          [10.03, 21.2],
        ],
      },
    })
    await navigate(page, `/projects/${VIDEO_PROJECT_ID}/clips/clip-0001`)
    await expect.poll(() => drawnPixels(page), { timeout: 10_000 }).toBeGreaterThan(1000)
    await page.evaluate(() => window.__veroclipEditor!.seekOutput(1.6))
    const video = page.locator('video')
    await expect(video).toHaveCount(1)
    await video.evaluate((v: HTMLVideoElement & { seeks?: number }) => {
      v.seeks = 0
      v.addEventListener('seeking', () => {
        v.seeks! += 1
      })
    })
    await page.locator('body').click({ position: { x: 5, y: 300 } })
    await page.keyboard.press(' ')
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 5000 })
      .toBeGreaterThan(10.8)
    expect(await video.evaluate((v: HTMLVideoElement & { seeks?: number }) => v.seeks)).toBe(1)
    await page.keyboard.press(' ')
  } finally {
    await launched.close()
  }
})
