// Parts of the native runtime that Expo cannot see from mobile/ alone. The build profiles change how EAS builds the app,
// and the bridge contract names the capabilities the shell advertises, so an OTA update can never advertise one its
// installed binary lacks.
module.exports = {
  extraSources: [
    { type: 'file', filePath: 'eas.json', reasons: ['nativeBuildProfiles'] },
    { type: 'file', filePath: '../src/contracts/nativeBridge.ts', reasons: ['nativeCapabilities'] },
  ],
}
