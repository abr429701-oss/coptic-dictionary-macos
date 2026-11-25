# Coptic Khmi - macOS

macOS version of the Coptic dictionary app. It runs the same React Native screens and data
(dictionary, Bible, Learn Coptic, training, etc.) through `react-native-web` inside an
Electron window. Derived from `coptic-dictionary-desktop` v1.0.9 (aligned with mobile 1.3.1);
this is a separate copy, the other repos are not modified.

The dictionary database ships inside the app, so search works offline from first launch.
Live content (remote Bible, audio/video) syncs or streams when online.

## Run (development)

```
npm install --legacy-peer-deps
npm run build:web      # exports the app to dist/
npm start              # opens the Electron window
```

Needs Node 20+.

## Build the macOS app

```
npm run dist:mac       # .zip in dist/ (x64 and arm64)
```

The .zip contains the .app bundle: unzip, then move Coptic Khmi.app to Applications.

Unsigned builds: macOS Gatekeeper will warn on first open. Right-click the app and choose
Open, or allow it in System Settings > Privacy & Security. Signed/notarized builds need an
Apple Developer certificate.
