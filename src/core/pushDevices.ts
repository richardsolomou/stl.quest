/** Devices one account keeps; registering another forgets the one seen longest ago. */
export const PUSH_DEVICES_PER_USER = 10

/** An Expo push token, as the app reads it from Expo's notification library. */
export const EXPO_PUSH_TOKEN = /^Expo(?:nent)?PushToken\[[^[\]\s]+\]$/
export const MAX_PUSH_TOKEN_LENGTH = 256
