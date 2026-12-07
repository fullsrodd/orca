import Constants from 'expo-constants'

export function hubVersionName(): string | null {
  const version = Constants.expoConfig?.version
  return typeof version === 'string' && version.length > 0 ? version.slice(0, 64) : null
}
