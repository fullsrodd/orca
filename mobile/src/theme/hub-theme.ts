// Orchimera Hub screens were drawn with the older flat tokens; this maps them onto today's theme.
import { getMobilePalette, radii as baseRadii } from './mobile-theme'

export { spacing, typography } from './mobile-theme'

export const colors = getMobilePalette()

export const radii = {
  ...baseRadii,
  row: baseRadii.mark + 2,
  card: baseRadii.surface,
  button: baseRadii.control,
  input: baseRadii.control,
  camera: baseRadii.control
} as const
