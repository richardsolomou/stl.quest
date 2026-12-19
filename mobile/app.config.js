// Derives the update service from the Expo project in app.json, and names the channel a delivery build listens on.
module.exports = ({ config }) => {
  const projectId = config.extra?.eas?.projectId
  const channel = process.env.MOBILE_UPDATE_CHANNEL
  return {
    ...config,
    updates: {
      ...config.updates,
      ...(projectId ? { url: `https://u.expo.dev/${projectId}` } : {}),
      ...(channel ? { requestHeaders: { 'expo-channel-name': channel } } : {}),
    },
  }
}
