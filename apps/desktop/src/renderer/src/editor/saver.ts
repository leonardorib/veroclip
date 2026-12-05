/** The editor's autosaver, writing through the bridge (autosave.ts has the logic). */
import { call } from '@/lib/api'
import { Autosaver } from './autosave'

export const autosaver = new Autosaver({
  update: (t, { ranges, ...rest }) =>
    call('clips:update', {
      ...t,
      patch: {
        ...rest,
        ...(ranges ? { ranges: ranges.map(([s, e]) => [s, e] as [number, number]) } : {}),
      },
    }),
  setLayout: (t, layout) => call('clips:setLayout', { ...t, layout }),
})
