import { describe, expect, it } from 'vitest'
import { parseProbe } from '../../src/main/media/probe'

describe('parseProbe', () => {
  it('reads a normal 16:9 file', () => {
    const r = parseProbe({
      streams: [
        {
          index: 0,
          codec_type: 'video',
          codec_name: 'av1',
          width: 1920,
          height: 1080,
          avg_frame_rate: '60/1',
          r_frame_rate: '60/1',
        },
        {
          index: 1,
          codec_type: 'audio',
          codec_name: 'opus',
          channels: 2,
          disposition: { default: 1 },
        },
      ],
      format: { duration: '9318.921' },
    })
    expect(r.info).toMatchObject({
      width: 1920,
      height: 1080,
      fps: 60,
      durationSec: 9318.921,
      audioStreams: 1,
      variableFrameRate: false,
    })
    expect(r.videoStream).toBe(0)
    expect(r.audioStream).toBe(1)
  })
  it('applies rotation from the display matrix (phone recordings)', () => {
    const r = parseProbe({
      streams: [
        {
          index: 0,
          codec_type: 'video',
          codec_name: 'hevc',
          width: 1920,
          height: 1080,
          avg_frame_rate: '29.97',
          r_frame_rate: '30/1',
          side_data_list: [{ side_data_type: 'Display Matrix', rotation: -90 }],
        },
        { index: 1, codec_type: 'audio', codec_name: 'aac', channels: 1 },
      ],
      format: { duration: '12.5' },
    })
    expect(r.info.width).toBe(1080)
    expect(r.info.height).toBe(1920)
    expect(r.info.rotation).toBe(270)
  })
  it('detects variable frame rate and picks the default audio track', () => {
    const r = parseProbe({
      streams: [
        {
          index: 0,
          codec_type: 'video',
          codec_name: 'h264',
          width: 1280,
          height: 720,
          avg_frame_rate: '2397/100',
          r_frame_rate: '60/1',
        },
        { index: 1, codec_type: 'audio', codec_name: 'aac', channels: 6, start_time: '0.2' },
        {
          index: 2,
          codec_type: 'audio',
          codec_name: 'aac',
          channels: 2,
          disposition: { default: 1 },
          start_time: '0.1',
        },
      ],
      format: { duration: '100' },
    })
    expect(r.info.variableFrameRate).toBe(true)
    expect(r.audioStream).toBe(2)
    expect(r.info.audioStreams).toBe(2)
    expect(r.audioOffsetSec).toBe(0.1)
  })
  it('reports where picture and sound start and end (late picture, truncated audio)', () => {
    const r = parseProbe({
      streams: [
        {
          index: 0,
          codec_type: 'video',
          codec_name: 'h264',
          width: 640,
          height: 360,
          avg_frame_rate: '30/1',
          r_frame_rate: '30/1',
          start_time: '1.300000',
        },
        {
          index: 1,
          codec_type: 'audio',
          codec_name: 'aac',
          channels: 2,
          start_time: '0.000000',
          duration: '40.000000',
        },
      ],
      format: { duration: '41.3', start_time: '0.000000' },
    })
    expect(r.videoStartSec).toBe(1.3)
    expect(r.audioEndSec).toBe(40)
  })
  it('measures start times from the file start, not from zero (MPEG-TS style 1.4 s offsets)', () => {
    const r = parseProbe({
      streams: [
        { index: 0, codec_type: 'video', width: 1280, height: 720, start_time: '1.5' },
        { index: 1, codec_type: 'audio', channels: 2, start_time: '1.4', duration: '10' },
      ],
      format: { duration: '10.2', start_time: '1.4' },
    })
    expect(r.videoStartSec).toBe(0.1)
    expect(r.audioEndSec).toBe(10)
    expect(r.audioOffsetSec).toBe(-0.1)
  })
  it('gives no audio end when the container does not say (WebM, MKV)', () => {
    const r = parseProbe({
      streams: [
        { index: 0, codec_type: 'video', width: 1920, height: 1080 },
        { index: 1, codec_type: 'audio', channels: 2, start_time: '0.008' },
      ],
      format: { duration: '60.3', start_time: '0.000000' },
    })
    expect(r.audioEndSec).toBeNull()
    expect(r.videoStartSec).toBe(0)
  })
  it('ignores cover art and reports no audio', () => {
    const r = parseProbe({
      streams: [
        {
          index: 0,
          codec_type: 'video',
          codec_name: 'mjpeg',
          width: 600,
          height: 600,
          disposition: { attached_pic: 1 },
        },
        {
          index: 1,
          codec_type: 'video',
          codec_name: 'h264',
          width: 1080,
          height: 1080,
          avg_frame_rate: '30/1',
          r_frame_rate: '30/1',
        },
      ],
      format: { duration: '5' },
    })
    expect(r.videoStream).toBe(1)
    expect(r.audioStream).toBeNull()
    expect(r.info.audioCodec).toBeNull()
  })
  it('rejects files without video', () => {
    expect(() => parseProbe({ streams: [{ index: 0, codec_type: 'audio' }], format: {} })).toThrow()
  })
})
