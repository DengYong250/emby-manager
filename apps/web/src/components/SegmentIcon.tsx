import { Icon } from './Icon'

export type SegmentTone = 'amber' | 'sky' | 'emerald' | 'rose'

export function SegmentIcon({ name, tone = 'amber' }: { name: string; tone?: SegmentTone }) {
  return <Icon name={name} size={14} strokeWidth={2} className="segment-icon" data-tone={tone} />
}
