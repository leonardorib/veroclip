import { cn } from '@/lib/utils'

/**
 * The VeroClip mark: a wide frame with a tall clip lifted out of it (16:9 in, 9:16 out).
 * It uses the brand token. The app icons in build/ draw the same shapes
 * (scripts/make-icons.mjs): change both together.
 */
export function Logo({
  className,
  withWordmark = true,
}: {
  className?: string
  withWordmark?: boolean
}) {
  return (
    <span className={cn('inline-flex items-center gap-2 font-semibold tracking-tight', className)}>
      <svg viewBox="0 0 32 32" className="size-7 shrink-0" aria-hidden="true">
        <rect x="2" y="2" width="28" height="28" rx="8" className="fill-brand" />
        <rect
          x="5"
          y="10.5"
          width="22"
          height="11"
          rx="2.2"
          fill="none"
          stroke="white"
          strokeOpacity="0.5"
          strokeWidth="1.8"
        />
        <rect x="14.5" y="6" width="7.5" height="20" rx="2" fill="white" />
      </svg>
      {withWordmark ? <span className="text-[1.05rem]">VeroClip</span> : null}
    </span>
  )
}
