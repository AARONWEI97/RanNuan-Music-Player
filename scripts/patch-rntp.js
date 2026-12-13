/**
 * Patch for react-native-track-player v4.1.2
 * 
 * Patch 1 - Issue: https://github.com/doublesymmetry/react-native-track-player/issues/2593
 * In bridgeless mode (newArchEnabled=true, React Native 0.76+), 
 * MusicService.emit() uses reactNativeHost.reactInstanceManager.currentReactContext
 * which returns null, causing ALL native-to-JS events to be silently dropped.
 * Fix: Replace with inherited reactContext from HeadlessJsTaskService.
 * 
 * Patch 2 - Issue: https://github.com/doublesymmetry/react-native-track-player/issues/2560
 * On RN 0.81+, MusicModule.kt passes nullable originalItem to Arguments.fromBundle()
 * which expects non-null, causing build failure.
 * Fix: Add null safety with `?: Bundle()`.
 */

const fs = require('fs');
const path = require('path');

const SERVICE_FILE = path.join(
  __dirname,
  '..',
  'node_modules',
  'react-native-track-player',
  'android',
  'src',
  'main',
  'java',
  'com',
  'doublesymmetry',
  'trackplayer',
  'service',
  'MusicService.kt'
);

const MODULE_FILE = path.join(
  __dirname,
  '..',
  'node_modules',
  'react-native-track-player',
  'android',
  'src',
  'main',
  'java',
  'com',
  'doublesymmetry',
  'trackplayer',
  'module',
  'MusicModule.kt'
);

function patchMusicService() {
  if (!fs.existsSync(SERVICE_FILE)) {
    console.log('[patch-rntp] MusicService.kt not found, skipping patch');
    return;
  }

  let content = fs.readFileSync(SERVICE_FILE, 'utf8');

  // Check if already patched
  if (content.includes('★ PATCHED')) {
    console.log('[patch-rntp] MusicService.kt already patched, skipping');
    return;
  }

  // Patch emit() method
  const oldEmit = `@MainThread
    private fun emit(event: String, data: Bundle? = null) {
        reactNativeHost.reactInstanceManager.currentReactContext
            ?.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            ?.emit(event, data?.let { Arguments.fromBundle(it) })
    }`;

  const newEmit = `@MainThread
    private fun emit(event: String, data: Bundle? = null) {
        // ★ PATCHED: Use inherited reactContext instead of reactNativeHost chain
        // In bridgeless mode (newArchEnabled=true), reactNativeHost.reactInstanceManager.currentReactContext
        // returns null, causing all events to be silently dropped.
        // See: https://github.com/doublesymmetry/react-native-track-player/issues/2593
        reactContext
            ?.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            ?.emit(event, data?.let { Arguments.fromBundle(it) })
    }`;

  if (content.includes(oldEmit)) {
    content = content.replace(oldEmit, newEmit);
    console.log('[patch-rntp] ✓ Patched MusicService.emit() method');
  } else {
    console.log('[patch-rntp] ⚠ Could not find MusicService.emit() to patch');
  }

  // Patch emitList() method
  const oldEmitList = `@MainThread
    private fun emitList(event: String, data: List<Bundle> = emptyList()) {
        val payload = Arguments.createArray()
        data.forEach { payload.pushMap(Arguments.fromBundle(it)) }

        reactNativeHost.reactInstanceManager.currentReactContext
            ?.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            ?.emit(event, payload)
    }`;

  const newEmitList = `@MainThread
    private fun emitList(event: String, data: List<Bundle> = emptyList()) {
        val payload = Arguments.createArray()
        data.forEach { payload.pushMap(Arguments.fromBundle(it)) }

        // ★ PATCHED: Same fix as emit() above
        reactContext
            ?.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            ?.emit(event, payload)
    }`;

  if (content.includes(oldEmitList)) {
    content = content.replace(oldEmitList, newEmitList);
    console.log('[patch-rntp] ✓ Patched MusicService.emitList() method');
  } else {
    console.log('[patch-rntp] ⚠ Could not find MusicService.emitList() to patch');
  }

  fs.writeFileSync(SERVICE_FILE, content, 'utf8');
  console.log('[patch-rntp] ✓ MusicService.kt patch applied');
}

function patchMusicModule() {
  if (!fs.existsSync(MODULE_FILE)) {
    console.log('[patch-rntp] MusicModule.kt not found, skipping patch');
    return;
  }

  let content = fs.readFileSync(MODULE_FILE, 'utf8');

  // Check if already patched
  if (content.includes('★ PATCHED_NULL_SAFETY')) {
    console.log('[patch-rntp] MusicModule.kt already patched, skipping');
    return;
  }

  // Patch: Every Arguments.fromBundle(originalItem) needs null safety
  // On RN 0.81+, originalItem can return null: Bundle?
  // https://github.com/doublesymmetry/react-native-track-player/issues/2560
  let patchCount = 0;
  content = content.replace(
    /Arguments\.fromBundle\([\s\S]*?originalItem\s*\)/g,
    (match) => {
      // Keep the content between fromBundle( and originalItem), add null safety before )
      return match.replace(/originalItem\s*\)/, 'originalItem ?: Bundle()) /* ★ PATCHED_NULL_SAFETY */');
    }
  );
  patchCount = (content.match(/★ PATCHED_NULL_SAFETY/g) || []).length;
  console.log(`[patch-rntp] ✓ Patched ${patchCount} MusicModule originalItem null safety occurrences`);

  fs.writeFileSync(MODULE_FILE, content, 'utf8');
  console.log('[patch-rntp] ✓ MusicModule.kt patch applied');
}

patchMusicService();
patchMusicModule();

// Keep Android extensions reproducible on npm install and update our own blocks in place.
function installExtension(file, name, anchor, update) {
  if (!fs.existsSync(file)) return;
  const raw = fs.readFileSync(file, 'utf8');
  const code = fs.readFileSync(path.join(__dirname, 'android', name + '.kt.inc'), 'utf8')
    .replace(/\r\n/g, '\n').trimEnd();
  const begin = '    // BEGIN RanNuan ' + name;
  const end = '    // END RanNuan ' + name;
  let source = raw.replace(/\r\n/g, '\n');
  if (source.includes(begin)) {
    if (!source.includes(end)) throw new Error('Incomplete Kotlin extension: ' + name);
    source = source.slice(0, source.indexOf(begin)) + source.slice(source.indexOf(end) + end.length + 2);
  }
  if (!source.includes(anchor)) throw new Error('Unsupported RNTP source: ' + name);
  source = update(source).replace(anchor, () => [begin, code, end, '', anchor].join('\n'));
  if (raw.includes('\r\n')) source = source.replace(/\n/g, '\r\n');
  if (source !== raw) fs.writeFileSync(file, source);
}

installExtension(SERVICE_FILE, 'RemoteStep', '    @MainThread\n    fun skip(index: Int)', source => {
  for (const [button, step] of [['NEXT', 1], ['PREVIOUS', -1]]) {
    const handler = 'MediaSessionCallback.' + button + ' -> remoteStep(' + step + ')';
    source = source.replace('MediaSessionCallback.' + button + ' -> emit(MusicEvents.BUTTON_SKIP_' + button + ')', handler);
    if (!source.includes(handler)) throw new Error('Missing media key handler: ' + button);
  }
  return source.replace('fun clear() {\n        player.clear()', 'fun clear() {\n        cancelSteps()\n        player.clear()')
    .replace('override fun onDestroy() {\n        super.onDestroy()', 'override fun onDestroy() {\n        cancelSteps()\n        stepWake?.let { if (it.isHeld) it.release() }\n        super.onDestroy()');
});
installExtension(MODULE_FILE, 'LocalAudio', '    override fun initialize() {', source => source);
