// Run real TypeScript services without starting Metro, a device or external APIs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(name, deps) {
  const file = path.join(__dirname, '../app', name.endsWith('.tsx') ? name : name + '.ts');
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  const requireStub = (id) => {
    if (!(id in deps)) throw new Error('Missing fixture for ' + id);
    return deps[id];
  };
  new Function('require', 'exports', js)(requireStub, exports);
  return exports;
}

const song = (id) => ({ id, name: 'Track ' + id, ar: [] });

test('自定义入口保存后还原顺序和隐藏项，忽略废弃项并接纳新增项', () => {
  const { arrangeSections, moveSection } = load('utils/sectionOrder', {});
  const items = ['local', 'history', 'download'].map(key => ({ key }));
  const order = moveSection(['history', 'local', 'deleted'], 1, -1);
  const saved = JSON.parse(JSON.stringify({ order, hidden: ['history'] }));
  assert.deepEqual(arrangeSections(items, saved).visible.map(item => item.key), ['local', 'download']);
  assert.deepEqual(arrangeSections(items).visible, items);
  assert.equal(moveSection(order, 0, -1), order);
});

test('选择行使用实测中心，支持多行翻译、首尾和正负偏移', () => {
  const { centeredLyric, lyricSeekSeconds, pullToCover } = load('utils/lyricSelection', {});
  const rows = [150, 237, 335, 406];
  assert.equal(centeredLyric(rows, 0, 300), 0);
  assert.equal(centeredLyric(rows, 81, 300), 1);
  assert.equal(centeredLyric(rows, 187, 300), 2);
  assert.equal(centeredLyric(rows, 275, 300), 3);
  assert.equal(centeredLyric([], 0, 300), null);
  assert.equal(lyricSeekSeconds(57400, 400), 57);
  assert.equal(lyricSeekSeconds(57400, -400), 57.8);
  assert.equal(lyricSeekSeconds(0, 500), 0);
  assert.equal(pullToCover(true, 8, 90), true);
  assert.equal(pullToCover(false, 8, 90), false);
  assert.equal(pullToCover(true, 70, 80), false);
  assert.equal(pullToCover(true, 1, 10), false);
});

test('歌词区轻点退出，拖动浏览不误跳，选中行右侧按钮按偏移跳转且不退出', () => {
  const hooks = [], actions = [];
  let cursor;
  const View = load('components/lyric/LyricView.tsx', {
    'react/jsx-runtime': require('react/jsx-runtime'),
    react: {
      useCallback: fn => fn, useEffect: () => {},
      useState: value => {
        const i = cursor++;
        if (!(i in hooks)) hooks[i] = value;
        return [hooks[i], v => { hooks[i] = v; }];
      },
      useRef: initial => hooks[cursor++] ??= { current: initial },
    },
    'react-native': { View: 'View', ScrollView: 'ScrollView', Pressable: 'Pressable', Text: 'Text', StyleSheet: { create: v => v } },
    '@expo/vector-icons': { MaterialCommunityIcons: 'Icon' },
    'react-native-reanimated': { useReducedMotion: () => true },
    '../../store/settingsStore': { useSettingsStore: () => false },
    '../../utils/format': load('utils/format', {}),
    '../../utils/lyricSelection': load('utils/lyricSelection', {}),
    './LyricLine': { default: 'LyricLine' },
  }).default;
  function render() {
    cursor = 0;
    return View({ lyric: { lrcTimeArray: [1000, 57400], lrcArray: [{ text: 'A' }, { text: 'B' }] },
      currentLineIndex: 0, offsetMs: 400, onExit: () => actions.push('exit'), onPlayFrom: s => actions.push(s) });
  }
  const layout = (y, height) => ({ nativeEvent: { layout: { y, height } } });
  render().props.onLayout(layout(0, 300));
  const list = render().props.children.props;
  const body = list.children.props;
  body.children[0].props.onLayout(layout(126, 48));
  body.children[1].props.onLayout(layout(174, 92));
  const start = { nativeEvent: { pageX: 70, pageY: 80 } };
  list.onTouchStart(start);
  body.onPress();
  assert.deepEqual(actions, ['exit']);
  const scroll = { nativeEvent: { contentOffset: { y: 70 } } };
  list.onTouchStart(start);
  list.onScrollBeginDrag(scroll);
  list.onScroll(scroll);
  list.onScrollEndDrag(scroll);
  body.onPress();
  assert.deepEqual(actions, ['exit']);
  const selected = render().props.children.props.children.props.children[1].props;
  assert.equal(selected.children[0].props.selected, true);
  const [time, button] = selected.children[1].props.children;
  assert.equal(time.props.children, '00:57');
  list.onTouchStart(start);
  button.props.onPress({ stopPropagation() {} });
  assert.deepEqual(actions, ['exit', 57]);
});

test('毫秒 YRC 解析保留文字和空格，匹配翻译与音译并定位长音、间奏', () => {
  const { parseLyric, getWordProgress, findCurrentLineIndex } = load('utils/lyricParser', {});
  const lyric = parseLyric({
    yrc: { lyric: '[1500,3000](1500,2000,0)晴 (4000,500,0)天\n[6000,1000](6000,1000,0)暖' },
    ytlrc: { lyric: '[00:01.50]第一句' }, yromalrc: { lyric: '[00:01.500]qing tian' },
  });
  assert.deepEqual(lyric.lrcTimeArray, [1500, 6000]);
  const line = lyric.lrcArray[0];
  assert.equal(line.text, '晴 天');
  assert.equal(line.trText, '第一句');
  assert.equal(line.romanized, 'qing tian');
  assert.deepEqual(getWordProgress(line.words, 2500), { wordIndex: 0, progress: 0.5 });
  assert.deepEqual(getWordProgress(line.words, 3900), { wordIndex: 0, progress: 1 });
  assert.equal(findCurrentLineIndex(lyric.lrcTimeArray, 1400), -1);
  assert.equal(findCurrentLineIndex(lyric.lrcTimeArray, 6500), 1);
  assert.equal(findCurrentLineIndex(lyric.lrcTimeArray, 1550), 0);
});

test('保留旧逐字格式，缺失逐字数据时回退普通歌词及重复时间戳', () => {
  const { parseLyric, findCurrentLineIndex } = load('utils/lyricParser', {});
  const old = parseLyric({ klyric: { lyric: '[00:01.00]<1000,100>一<1100,500>二' } });
  assert.equal(old.lrcArray[0].text, '一二');
  const normal = parseLyric({ yrc: { lyric: 'bad' }, lrc: { lyric: '[00:00]前奏\n[00:02.30][00:04.5]A\n[00:04.5]B' } });
  assert.deepEqual(normal.lrcTimeArray, [0, 2300, 4500, 4500]);
  assert.equal(findCurrentLineIndex(normal.lrcTimeArray, 4500), 3);
  assert.equal(parseLyric({}), null);
});

test('署名只显示一次，逐字缺句按普通时间轴补齐，保留重复副歌和翻译', () => {
  const { parseLyric } = load('utils/lyricParser', {});
  const credit = '{"t":0,"c":[{"tx":"演唱 "},{"tx":"小暖"}]}\n';
  const lyric = parseLyric({
    yrc: { lyric: credit + '[16210,3460](16210,670,0)晴(16880,410,0)天\n[23100,500](23100,400,0)晴天' },
    lrc: { lyric: credit + '{broken\n[00:15.10]晴 天\n[00:20]云\n[00:21]\n[00:23.1]晴天' },
    tlyric: { lyric: '[00:15.10]sun\n[00:20]cloud' },
    ytlrc: { lyric: '[00:23.1]sunny' },
    romalrc: { lyric: '[00:20]yun' },
  });
  assert.deepEqual(lyric.lrcTimeArray, [0, 16210, 20000, 23100]);
  assert.deepEqual(lyric.lrcArray.map(l => l.text), ['演唱 小暖', '晴天', '云', '晴天']);
  assert.deepEqual(lyric.lrcArray.map(l => l.trText), ['', 'sun', 'cloud', 'sunny']);
  assert.equal(lyric.lrcArray[2].romanized, 'yun');
});

test('歌词优先新版，网络异常或缺失时回退普通接口', async () => {
  for (const mode of ['new', 'error', 'empty']) {
    const calls = [];
    const { getMusicLrc } = load('api/music', {
      '@react-native-async-storage/async-storage': {}, '../store/settingsStore': {},
      './request': { default: { get: async (url, { params }) => {
        calls.push(url);
        assert.equal(params.id, 12);
        if (url === '/lyric') return { data: { lrc: { lyric: '[00:01]旧' } } };
        if (mode === 'error') throw Error('network');
        return { data: mode === 'new' ? { yrc: { lyric: '[200,100](200,100,0)新' } } : {} };
      } } },
    });
    const result = await getMusicLrc(12);
    assert.deepEqual(calls, mode === 'new' ? ['/lyric/new'] : ['/lyric/new', '/lyric']);
    assert.ok(result.data[mode === 'new' ? 'yrc' : 'lrc']);
  }
});

test('发现轮播按平台传参，兼容两种返回结构，无移动图片时改取 PC，过滤非网页链接', async () => {
  const calls = [];
  const { discoverBanners } = load('api/home', { './request': { default: { get: async (url, { params }) => {
    calls.push([url, params.type]);
    if (params.type === 2) return { data: { banners: [{}] } };
    const item = { targetId: '23', targetType: '10', url: 'bad://abc' };
    return params.type === 1
      ? { data: { banners: [{ ...item, pic: 'http://p1.music.126.net/a' }] } }
      : { data: { data: { banners: [{ ...item, imageUrl: 'https://x/b', url: 'https://x/activity' }] } } };
  } } } });
  assert.deepEqual((await discoverBanners('android'))[0],
    { targetType: 10, targetId: 23, imageUrl: 'https://p1.music.126.net/a', url: undefined });
  assert.equal((await discoverBanners('ios'))[0].url, 'https://x/activity');
  await discoverBanners('web');
  assert.deepEqual(calls, [1, 2, 0, 0].map(type => ['/banner', type]));
});

test('本地封面与标签按版本缓存，限制并发，保留原始播放地址和无标签的文件名', async () => {
  let busy = 0, max = 0;
  const calls = [];
  const readLocalAudio = async (uri, version) => {
    max = Math.max(max, ++busy);
    calls.push([uri, version]);
    await new Promise(resolve => setImmediate(resolve));
    busy--;
    if (uri.includes('folder')) throw new Error('no metadata');
    return { title: '新标题', artist: '小暖', album: '午后', duration: 234000, artwork: 'file:///cache/1.jpg' };
  };
  const { localMetadata } = load('services/localMetadata', {
    'react-native': { Platform: { OS: 'android' }, NativeModules: { TrackPlayerModule: { readLocalAudio } } },
  });
  const item = { ...song('local-13'), localUri: 'file:///audio.mp3', localModified: 1 };
  const results = await Promise.all([item, item, ...[1, 2, 3].map(i => ({
    ...song('local-folder-' + i), localUri: 'content://folder/' + i,
  }))].map(localMetadata));
  assert.equal(max, 2);
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[0], ['content://media/external/audio/media/13', '1']);
  assert.equal(results[1].al.picUrl, 'file:///cache/1.jpg');
  assert.equal(results[1].ar[0].name, '小暖');
  assert.equal(results[1].localUri, item.localUri);
  assert.equal(results[2].name, 'Track local-folder-1');
  await localMetadata({ ...item, localModified: 2 });
  assert.equal(calls.length, 5);
});

test('首页不再请求或渲染新歌，保留探索入口与旧配置，发现页独立加载新歌并定位', async () => {
  const calls = [], targets = [], positions = [];
  let route = { name: 'Home' };
  let effects = [], focus, cursor = 0, hooks = [];
  const deps = {
    react: {
      default: require('react'), useMemo: fn => fn(), useCallback: fn => fn,
      useEffect: fn => effects.push(fn), useRef: value => hooks[cursor++] ??= { current: value },
      useState: initial => {
        const i = cursor++;
        if (!(i in hooks)) hooks[i] = initial;
        return [hooks[i], v => { hooks[i] = v; }];
      },
    },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-native': {
      Dimensions: { get: () => ({ width: 360 }) }, Platform: { OS: 'android' },
      InteractionManager: { runAfterInteractions: cb => cb() }, StyleSheet: { create: o => o },
      ScrollView: 'ScrollView', TouchableOpacity: 'Button', Text: 'Text', View: 'View',
    },
    '@react-navigation/native': {
      useFocusEffect: cb => { focus = cb; }, useRoute: () => route,
      useNavigation: () => ({ navigate: (...args) => targets.push(args), setParams: params => { route.params = params; } }),
    },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0 }) },
    'expo-linear-gradient': {}, '@expo/vector-icons': {},
    '../components/music/useTrackMenu': { useTrackMenu: () => ({}) },
    '../hooks/usePlayer': { usePlayer: () => ({}) },
    '../hooks/usePlaylist': { usePlaylist: () => ({}) },
    '../theme/ThemeContext': { useAppTheme: () => ({ colors: {} }) },
    '../theme/spacing': { Spacing: {}, BorderRadius: {} }, '../theme/typography': { Typography: {} },
    '../api/music': {}, '../api/home': new Proxy({}, { get: (_, name) => async () => {
      calls.push(name);
      return name === 'discoverBanners' ? [] : { data: { result: [song(1)] } };
    } }),
    '../api/list': { getToplist: async () => ({ data: {} }) },
    '../store/playerStore': {}, '../store/userStore': { useUserStore: () => null },
    '../store/playHistoryStore': { usePlayHistoryStore: () => [] },
    '../store/settingsStore': { useSettingsStore: () => ({ order: ['songs', 'shortcuts', 'daily'], hidden: ['artists'] }) },
    '../utils/sectionOrder': load('utils/sectionOrder', {}),
    '../components/common/SectionEditor': { default: 'SectionEditor' }, '../components/common/NetworkImage': {},
    '../../assets/dog-theme/A_dreamy__warm_abstract_backgr_2026-05-18T07-11-30.png': 1, '../../top-logo.png': 2,
  };
  const Screen = load('screens/HomeScreen.tsx', deps).default;
  const render = () => {
    effects = []; cursor = 0;
    const elements = [];
    function collect(node) {
      if (Array.isArray(node)) node.forEach(collect);
      else if (node?.props) { elements.push(node); collect(node.props.children); }
    }
    collect(Screen());
    return elements;
  };
  const mount = async () => {
    hooks = [];
    render();
    effects.forEach(run => run());
    await new Promise(resolve => setImmediate(resolve));
    return render();
  };
  const home = await mount();
  assert.deepEqual(calls, ['getPersonalizedPlaylist']);
  assert.ok(home.find(e => e.type === 'SectionEditor').props.items.every(i => i.key !== 'songs'));
  assert.ok(!home.some(e => e.props.children === '推荐新歌'));
  home.find(e => e.type === 'Button' && e.props.children?.[1]?.props?.children === '探索新歌').props.onPress();
  assert.equal(targets[0][0], 'Discover');
  route = { name: 'Discover', params: targets[0][1] };
  const discover = await mount();
  assert.equal(calls.filter(n => n === 'getRecommendMusic').length, 1);
  assert.equal(discover.filter(e => e.props.children === '推荐新歌').length, 1);
  discover.find(e => e.type === 'View' && e.props.onLayout).props.onLayout({ nativeEvent: { layout: { y: 450 } } });
  const list = render().find(e => e.type === 'ScrollView');
  list.props.ref.current = { scrollTo: p => positions.push(p.y) };
  const previous = global.requestAnimationFrame;
  try {
    global.requestAnimationFrame = fn => { fn(); return 1; };
    focus(); render(); focus();
    assert.deepEqual(positions, [450]);
  } finally { global.requestAnimationFrame = previous; }
});

function menuFixture(selected, overrides = {}) {
  const state = [];
  let cursor = 0;
  const messages = [], routes = [], changes = [];
  const queue = { playList: [song('1')], setPlayList(list) { this.playList = list; } };
  const { useSongActionSheet } = load('hooks/useSongActionSheet', {
    react: {
      useCallback: fn => fn, useMemo: fn => fn(),
      useState: initial => {
        const i = cursor++;
        if (!(i in state)) state[i] = initial;
        return [state[i], value => { state[i] = value; }];
      },
      useRef: initial => state[cursor++] ??= { current: initial },
    },
    '@react-navigation/native': { useNavigation: () => ({ navigate: (...args) => routes.push(args) }) },
    '../api/music': { updatePlaylistTracks: async params => { changes.push(params); return { data: { code: 200 } }; } },
    '../api/user': { getUserPlaylist: async () => ({ data: { code: 200, playlist: [
      { id: 8, creator: { userId: 1 }, name: '自建' }, { id: 9, creator: { userId: 2 } },
      { id: 10, creator: { userId: 1 }, specialType: 5 },
    ] } }) },
    '../store/userStore': { useUserStore: { getState: () => ({ user: { userId: 1 } }) } },
    '../store/playlistStore': { usePlaylistStore: { getState: () => queue } },
    '../services/queueKeeper': { onPlayModeChanged: async () => {} },
    './useFavorite': { useFavorite: () => ({ isFavorite: () => true, toggleFavorite: async () => false }) },
    './useDownload': { useDownload: () => ({ checkDownloaded: () => false }) },
    '../components/ui/Toast': { showToast: msg => messages.push(msg.title) },
    '../utils/format': {},
  });
  const render = () => { cursor = 0; return useSongActionSheet({ onPlay() {}, onReparse() {}, ...overrides }); };
  const open = () => render().handlePress(selected, 3);
  const items = () => Object.fromEntries(render().actionItems.map(item => [item.key, item]));
  open();
  return { open, items, queue, messages, routes, changes };
}

test('三点菜单支持合作歌手、专辑、评论和 MV，收藏与歌单操作针对选中的歌曲', async () => {
  const s = { ...song(2), ar: [{ id: 3 }, { id: 4 }], al: { id: 5 }, mvid: 6 };
  let removed;
  const m = menuFixture(s, { onUnlike: id => { removed = id; } });
  assert.ok(m.items()['artist-3'] && m.items()['artist-4'] && m.items().album && m.items().mv);
  assert.equal(m.items().like.label, '取消收藏');
  await m.items().like.onPress();
  assert.equal(removed, 2);
  m.open();
  m.items().comment.onPress();
  assert.deepEqual(m.routes, [['Comment', { id: 2, type: 'music' }]]);
  m.open();
  await m.items().add.onPress();
  assert.deepEqual(Object.keys(m.items()), ['back', 'list-8']);
  await m.items()['list-8'].onPress();
  assert.deepEqual(m.changes, [{ op: 'add', pid: 8, tracks: '2' }]);
});

test('本地菜单不请求云操作，播放队列去重且保留选中位置', () => {
  let index;
  const m = menuFixture({ ...song('local-2'), localUri: 'file:///a.mp3' },
    { onPlay: (_, i) => { index = i; }, onRemoveFromQueue() {} });
  assert.deepEqual(Object.keys(m.items()), ['play', 'next', 'queue', 'details', 'unqueue']);
  m.items().play.onPress();
  assert.equal(index, 3);
  m.open();
  m.items().queue.onPress();
  assert.deepEqual(m.queue.playList.map(t => t.id), ['1', 'local-2']);
  const other = menuFixture(song(1));
  other.items().queue.onPress();
  assert.equal(other.queue.playList.length, 1);
  assert.equal(other.messages[0], '歌曲已在队列中');
});

function queueStore() {
  const calls = [];
  const { usePlaylistStore } = load('store/playlistStore', {
    zustand: { create: () => require('zustand/vanilla').createStore },
    'zustand/middleware': { persist: f => f, createJSONStorage: () => ({}) },
    '@react-native-async-storage/async-storage': {},
    './playerStore': { usePlayerStore: { setState: state => calls.push(state.playMusic) } },
    '../services/trackPlayerService': { stopPlayback: () => calls.push('stop') },
    '../services/queueKeeper': { onPlayModeChanged: () => calls.push('refresh') },
  });
  usePlaylistStore.setState({ playList: [1, 2, 3, 4].map(song), playListIndex: 1 });
  return { store: usePlaylistStore.getState(), calls };
}

test('移除前面的歌曲不切歌，删除当前曲选择后继，删除最后一首停止并清空', () => {
  const { store, calls } = queueStore();
  assert.equal(store.removeFromPlayList(1), undefined);
  assert.equal(store.getCurrentSong().id, 2);
  assert.equal(store.removeFromPlayList(2).id, 3);
  store.setPlayListIndex(1);
  assert.equal(store.removeFromPlayList(4).id, 3);
  store.removeFromPlayList(3);
  assert.equal(store.getCurrentSong(), undefined);
  assert.deepEqual(calls, ['refresh', 'stop', null, 'refresh']);
});

test('把当前歌曲设为下一首不打乱索引，移动前面的曲目后仍锁定正在播放的歌曲', () => {
  const { store } = queueStore();
  store.addToNextPlay(song(2));
  assert.equal(store.getCurrentSong().id, 2);
  store.addToNextPlay(song(1));
  assert.equal(store.getCurrentSong().id, 2);
  store.nextPlay();
  assert.equal(store.getCurrentSong().id, 1);
});

test('已生成的 Android 工程声明音频权限', (t) => {
  const file = path.join(__dirname, '../android/app/src/main/AndroidManifest.xml');
  if (!fs.existsSync(file)) return t.skip('尚未生成 Android 工程');
  assert.match(fs.readFileSync(file, 'utf8'), /<uses-permission\s[^>]*android:name="android\.permission\.READ_MEDIA_AUDIO"/,
    '请将 Expo 的音频权限同步到原生工程，并重新构建 APK');
});

function localLibrary(overrides = {}, entries = []) {
  const media = {
    isAvailableAsync: async () => true,
    getPermissionsAsync: async () => ({ granted: true }),
    getAssetsAsync: async () => ({ assets: [], hasNextPage: false }),
    ...overrides,
  };
  return load('services/localMusic', {
    'react-native': { Platform: { OS: 'android' } },
    'expo-media-library': media,
    'expo-file-system/legacy': { StorageAccessFramework: { readDirectoryAsync: async () => entries } },
  });
}

test('本地扫描只申请音频，设置返回时只检查已有授权', async () => {
  const calls = [];
  const library = localLibrary({
    getPermissionsAsync: async (...args) => {
      calls.push(['check', ...args]);
      return { granted: false, canAskAgain: true };
    },
    requestPermissionsAsync: async (...args) => {
      calls.push(['request', ...args]);
      return { granted: true };
    },
  });
  assert.deepEqual(await library.scanDeviceMusic(true), { status: 'ready', songs: [] });
  assert.equal((await library.scanDeviceMusic(false)).status, 'denied');
  assert.deepEqual(calls, [
    ['check', false, ['audio']], ['request', false, ['audio']], ['check', false, ['audio']],
  ]);
});

test('权限被永久拒绝或模块不可用时不拉起授权或读取媒体', async () => {
  const calls = [];
  const stubs = {
    getPermissionsAsync: async () => ({ granted: false, canAskAgain: false }),
    requestPermissionsAsync: async () => calls.push('request'),
    getAssetsAsync: async () => calls.push('read'),
  };
  assert.equal((await localLibrary(stubs).scanDeviceMusic(true)).status, 'blocked');
  const missing = localLibrary({ ...stubs, isAvailableAsync: async () => false });
  assert.equal((await missing.scanDeviceMusic(true)).status, 'unavailable');
  assert.deepEqual(calls, []);
});

test('媒体库跨 500 首分页，去重并保留时长、特殊字符及无路径音频', async () => {
  const assets = Array.from({ length: 501 }, (_, i) => ({
    id: String(i + 1), uri: 'file:///Music/' + i + '.mp3', duration: 1.25,
  }));
  assets[0].uri = 'file:///Music/晚风 #1.flac';
  assets[1].uri = 'file://null';
  assets.push(assets[0]);
  const pages = [];
  const library = localLibrary({
    getAssetsAsync: async ({ first, mediaType, after }) => {
      const start = Number(after || 0);
      pages.push([start, mediaType]);
      const end = start + first;
      return { assets: assets.slice(start, end), hasNextPage: end < assets.length, endCursor: String(end) };
    },
  });
  const { songs } = await library.scanDeviceMusic(false);
  assert.deepEqual(pages, [[0, 'audio'], [250, 'audio'], [500, 'audio']]);
  assert.equal(songs.length, 501);
  assert.equal(songs[0].name, '晚风 #1');
  assert.equal(songs[0].localUri, 'content://media/external/audio/media/1');
  assert.equal(songs[1].localUri, 'content://media/external/audio/media/2');
  assert.equal(songs[1].name, '未命名音频');
  assert.equal(songs[500].duration, 1250);
  assert.equal(songs[500].localUri, 'file:///Music/500.mp3');
});

test('媒体库分页游标重复时报告失败，取消扫描后不再请求下一页', async () => {
  let pages = 0;
  const library = localLibrary({ getAssetsAsync: async () => {
    pages++;
    return { assets: [], hasNextPage: true, endCursor: '1' };
  } });
  assert.equal((await library.scanDeviceMusic(false)).status, 'failed');
  assert.equal(pages, 2);
  await library.scanDeviceMusic(false, () => pages >= 3);
  assert.equal(pages, 3);
});

test('文件夹扫描保留原始授权 URI，解码名称并跳过重复项目和非音频文件', async () => {
  const uri = 'content://provider/document/' + encodeURIComponent('primary:Music/暖 风.FLAC');
  const library = localLibrary({}, [uri, uri, 'content://provider/text.txt', 'content://provider/Music']);
  const songs = await library.scanMusicFolder('content://provider/tree/Music');
  assert.equal(songs.length, 1);
  assert.equal(songs[0].name, '暖 风');
  assert.equal(songs[0].localUri, uri);
  assert.match(songs[0].id, /^local-folder-/);
  assert.equal((await library.scanMusicFolder('content://provider/tree/Music'))[0].id, songs[0].id);
});

function fixture(ids = [1, 2, 3, 4], mode = 0) {
  const snap = { playList: ids.map(song), playMode: mode, localUris: {} };
  const db = new Map([['playback-snapshot-v1', JSON.stringify(snap)]]);
  const storage = {
    getItem: async (k) => db.get(k) ?? null,
    setItem: async (k, v) => { db.set(k, v); },
    removeItem: async (k) => { db.delete(k); },
    multiRemove: async (keys) => keys.forEach((key) => db.delete(key)),
  };
  const state = { queue: [song(ids[0])], index: 0, status: 'playing', skips: [], plays: 0, seeks: [] };
  const player = {
    getQueue: async () => state.queue.slice(),
    getActiveTrack: async () => state.queue[state.index],
    getActiveTrackIndex: async () => state.index,
    getPlaybackState: async () => ({ state: state.status }),
    setRepeatMode: async (mode) => { state.repeat = mode; },
    add: async (track) => { state.queue.push(track); },
    remove: async (index) => state.queue.splice(index, 1),
    seekTo: async (pos) => state.seeks.push(pos),
    skip: async (i) => { state.index = i; state.skips.push(i); },
    play: async () => { state.status = 'playing'; state.plays++; },
  };
  const calls = [];
  const api = {
    get: async (url, { params }) => {
      calls.push(params.source || 'netease');
      if (url === '/song/url/v1') return { data: { data: [{ url: 'official-' + params.id }] } };
      return { data: { data: { url: 'alternate-' + params.id } } };
    },
  };
  const deps = {
    '@react-native-async-storage/async-storage': { default: storage },
    'react-native-track-player': { default: player, State: { Ended: 'ended' }, RepeatMode: { Track: 1, Off: 0 } },
    'react-native': { Platform: { OS: 'android' } },
    '../constants/config': { PLAY_MODE_LOOP: 1, PLAY_MODE_SEQUENTIAL: 0, PLAY_MODE_SHUFFLE: 2 },
    '../api/request': { default: api, setApiBaseUrl: () => {} },
    '../store/playlistStore': { usePlaylistStore: { getState: () => snap, persist: { hasHydrated: () => true } } },
    '../store/settingsStore': { useSettingsStore: { getState: () => ({}) } },
    '../store/downloadStore': { useDownloadStore: { getState: () => ({}) } },
    axios: {},
  };
  deps['./localMetadata'] = deps['../services/localMetadata'] = load('services/localMetadata', deps);
  deps['./playGen'] = load('services/playGen', deps);
  deps['./SongSourceConfigManager'] = load('services/SongSourceConfigManager', deps);
  deps['./musicParserService'] = load('services/musicParserService', deps);
  const queue = load('services/queueKeeper', deps);
  return { db, calls, state, api, snap, player, deps, ...queue,
    parser: deps['./musicParserService'].musicParser,
    prefs: deps['./SongSourceConfigManager'].SourceConfigManager };
}

test('后台播放服务重复启动后每个媒体按键只处理一次，连按不丢失', async () => {
  const f = fixture();
  f.state.queue = [1, 2, 3, 4, 5, 6].map(song);
  const listeners = {};
  const native = f.deps['react-native-track-player'];
  native.Event = new Proxy({}, { get: (_, key) => key });
  f.player.addEventListener = (name, fn) => (listeners[name] ??= []).push(fn);
  const service = load('services/playbackService', { ...f.deps, './queueKeeper': f });
  void service.PlaybackService();
  void service.PlaybackService();
  assert.equal(listeners.RemoteNext.length, 1);
  assert.equal(listeners.RemotePrevious.length, 1);
  await Promise.all(Array.from({ length: 5 }, () => listeners.RemoteNext[0]()));
  assert.deepEqual(f.state.skips, [5]);
  await Promise.all(Array.from({ length: 5 }, () => listeners.RemotePrevious[0]()));
  assert.deepEqual(f.state.skips, [5, 0]);
  await listeners.RemoteNext[0]({ steps: 5, anchor: '1', sentAt: Date.now() - 15000 });
  await listeners.RemoteNext[0]({ steps: 5, anchor: '9', sentAt: Date.now() });
  await Promise.all([listeners.RemoteNext[0](), listeners.RemotePrevious[0]()]);
  f.player.pause = async () => { f.state.status = 'paused'; };
  await Promise.all([listeners.RemoteNext[0]({ steps: 5, anchor: '1', sentAt: Date.now() }), listeners.RemotePause[0]()]);
  assert.equal(f.state.status, 'paused');
  assert.deepEqual(f.state.skips, [5, 0]);
  assert.equal(f.calls.length, 0);
});

test('无界面且没有预载下一首时，系统按键能通过快照前后切换，暂停时不抢播', async () => {
  const f = fixture(['local-1', 'local-2']);
  f.snap.playList.forEach((s) => { s.localUri = 'content://media/' + s.id; });
  f.db.set('playback-snapshot-v1', JSON.stringify(f.snap));
  f.player.reset = async () => { f.state.queue = []; f.state.index = 0; };
  f.player.getPlayWhenReady = async () => f.state.status === 'playing';
  await f.playRemoteStep(1);
  await f.ensureNativeQueue('pb-active');
  assert.equal(f.state.queue[0].url, 'content://media/local-2');
  assert.equal(f.state.plays, 1);
  f.state.status = 'paused';
  await f.playRemoteStep(-1);
  await f.ensureNativeQueue('pb-active');
  assert.equal(f.state.queue[0].url, 'content://media/local-1');
  assert.equal(f.state.plays, 1);
  assert.deepEqual(f.calls, []);
});

test('处理系统切歌请求期间播放代次发生变化，不重置新队列', async () => {
  const f = fixture();
  f.parser.resolvePlayback = async () => {
    await f.deps['./playGen'].bumpPlayGen();
    return { url: 'old', source: 'netease' };
  };
  f.player.getPlayWhenReady = async () => true;
  f.player.reset = async () => assert.fail('旧请求清空了新队列');
  await f.playRemoteStep(1);
  assert.equal(f.state.plays, 0);
});

test('原生队列没有历史时，向前五首跨过歌单边界仍只跳转一次', async () => {
  const f = fixture([1, 2, 3, 4, 5, 6, 7]);
  f.player.reset = async () => { f.state.queue = []; f.state.index = 0; };
  f.player.getPlayWhenReady = async () => true;
  await f.playRemoteStep(-5, () => true, '1');
  await f.ensureNativeQueue('pb-active');
  assert.equal(f.state.queue[0].id, '3');
  assert.equal(f.state.plays, 1);
});

test('锁屏切歌请求在解析中被新按键取消，迟到结果不调用 reset', async () => {
  const f = fixture([1, 2, 3]);
  let valid = true;
  f.parser.resolvePlayback = async () => {
    valid = false;
    return { url: 'late', source: 'netease' };
  };
  f.player.getPlayWhenReady = async () => true;
  f.player.reset = async () => assert.fail('迟到的结果不能改变队列');
  await f.playRemoteStep(2, () => valid, '1');
  assert.equal(f.state.plays, 0);
});

function switchFixture() {
  const f = fixture([1]);
  const { deps, state, player } = f;
  const native = deps['react-native-track-player'];
  native.Event = { PlaybackState: 'playback-state' };
  native.State = { ...native.State, Playing: 'playing', Paused: 'paused', Error: 'error' };
  state.queue[0] = { ...song(1), url: 'old', rnSource: 'netease' };
  state.status = 'paused';
  Object.assign(player, {
    getProgress: async () => ({ position: 73, duration: 180 }),
    getPlayWhenReady: async () => state.status === 'playing',
    pause: async () => { state.status = 'paused'; },
    reset: async () => { state.queue = []; },
    addEventListener: () => ({ remove() {} }),
  });
  const ui = {
    playMusic: song(1), setIsLoading() {}, setIsPlay() {},
  };
  deps.react = { useCallback: fn => fn };
  deps['../store/playerStore'] = {
    usePlayerStore: Object.assign(() => ui, { getState: () => ui, setState: (values) => Object.assign(ui, values) }),
  };
  deps['../store/playHistoryStore'] = {};
  deps['../store/settingsStore'].useSettingsStore.getState = () => ({ musicQuality: 'higher', enableMusicParsing: true });
  deps['../services/trackPlayerService'] = load('services/trackPlayerService', deps);
  deps['../services/SongSourceConfigManager'] = deps['./SongSourceConfigManager'];
  deps['../services/musicParserService'] = deps['./musicParserService'];
  deps['../services/downloadService'] = { getSongLocalUri: () => null };
  deps['../services/queueKeeper'] = { ensureNativeQueue: async () => {}, refreshQueuedSource: f.refreshQueuedSource };
  return { ...f, ui, ...load('hooks/usePlayer', deps) };
}

test('点选句播放键才从该句开播，切换歌曲或正在加载时丢弃迟到请求', async () => {
  const f = switchFixture();
  const { playFromLyric } = f.usePlayer();
  f.ui.setCurrentProgress = seconds => { f.ui.progress = seconds; };
  await playFromLyric(99, 12);
  f.ui.isLoading = true;
  await playFromLyric(1, 10);
  assert.deepEqual(f.state.seeks, []);
  f.ui.isLoading = false;
  await playFromLyric(1, 57);
  assert.deepEqual(f.state.seeks, [57]);
  assert.equal(f.ui.progress, 57);
  assert.equal(f.state.plays, 1);
  f.player.seekTo = async () => { f.state.queue = [song(3)]; };
  await playFromLyric(1, 108);
  assert.equal(f.state.plays, 1);
  assert.equal(f.ui.progress, 57);
});

test('为未播放的歌曲选择音源只保存偏好，不打断当前歌曲', async () => {
  const f = switchFixture();
  assert.equal(await f.changeSongSource(song(7), 'bodian'), true);
  assert.equal(f.ui.playMusic.id, 1);
  assert.equal(f.state.queue[0].url, 'old');
  assert.equal(f.state.status, 'paused');
  assert.deepEqual((await f.prefs.getConfig(7)).sources, ['bodian']);
});

test('更改预载歌曲的音源保留前面的曲目，后续使用新偏好', async () => {
  const f = fixture();
  await f.ensureNativeQueue('play-start');
  const [first, second] = f.state.queue;
  await f.prefs.setConfig(3, ['bodian']);
  await f.refreshQueuedSource(3);
  assert.equal(f.state.queue[0], first);
  assert.equal(f.state.queue[1], second);
  assert.equal(f.state.queue[2].rnSource, 'bodian');
  assert.deepEqual(f.state.queue.map(item => +item.id), [1, 2, 3, 4]);
});

test('暂停换源保留进度，切回自动清除本曲偏好', async () => {
  const f = switchFixture();
  assert.equal(await f.changeSongSource(song(1), 'bodian'), true);
  assert.equal(f.ui.activeSource, 'bodian');
  assert.equal(f.state.status, 'paused');
  assert.deepEqual(f.state.seeks, [73]);
  assert.deepEqual((await f.prefs.getConfig(1)).sources, ['bodian']);
  assert.equal(await f.changeSongSource(song(1), 'auto'), true);
  assert.equal(await f.prefs.getConfig(1), null);
  assert.equal(f.ui.activeSource, 'netease');
});

test('手动源解析失败时不重置原生队列，也不修改偏好', async () => {
  const f = switchFixture();
  await f.prefs.setConfig(1, ['netease']);
  f.parser.select = async () => null;
  await assert.rejects(f.changeSongSource(song(1), 'qq'));
  assert.equal(f.state.queue[0].url, 'old');
  assert.deepEqual((await f.prefs.getConfig(1)).sources, ['netease']);
});

test('原生加载新音源报错时恢复原曲与进度', async () => {
  const f = switchFixture();
  f.player.getPlaybackState = async () => ({ state: f.state.queue[0].url === 'old' ? 'paused' : 'error' });
  await assert.rejects(f.changeSongSource(song(1), 'qq'));
  assert.equal(f.state.queue[0].url, 'old');
  assert.equal(f.state.seeks.at(-1), 73);
  assert.equal(await f.prefs.getConfig(1), null);
});

test('用户已切歌时迟到的手动源不抢播', async () => {
  const f = switchFixture();
  f.parser.select = async () => {
    f.ui.playMusic = song(2);
    return { url: 'late', source: 'qq' };
  };
  assert.equal(await f.changeSongSource(song(1), 'qq'), false);
  assert.equal(f.ui.playMusic.id, 2);
  assert.equal(await f.prefs.getConfig(1), null);
});

test('A: 曲末补到第一首立即续播，无需等后续解析或亮屏', async () => {
  const f = fixture();
  f.state.status = 'ended';
  await f.ensureNativeQueue('pb-ended');
  assert.deepEqual(f.state.skips, [1]);
  assert.equal(f.state.plays, 1);
  assert.equal(f.calls.length, 1);
});

test('A: 已有下一首，重复曲末事件只续播一次', async () => {
  const f = fixture();
  f.state.status = 'ended';
  f.state.queue.push(song(2));
  await Promise.all(['pb-ended', 'pb-queue-ended', 'playback-end'].map(f.ensureNativeQueue));
  assert.deepEqual(f.state.skips, [1]);
  assert.equal(f.state.plays, 1);
});

test('曲末信号打断远端慢请求，已排好的下一首立刻开播', async () => {
  const f = fixture();
  f.state.queue.push(song(2));
  let notify;
  const waiting = new Promise((resolve) => { notify = resolve; });
  f.parser.resolvePlayback = async () => {
    notify();
    return new Promise(() => {});
  };
  const inflight = f.ensureNativeQueue('pb-progress');
  await waiting;
  f.state.status = 'ended';
  await f.ensureNativeQueue('pb-queue-ended');
  await inflight;
  assert.deepEqual(f.state.skips, [1]);
});

test('手动选歌后即使旧歌的首个预载请求一直挂起，也能为新歌补队', async () => {
  const f = fixture();
  let notify;
  const waiting = new Promise((resolve) => { notify = resolve; });
  f.parser.resolvePlayback = async (item) => {
    if (item.id === 2) {
      notify();
      return new Promise(() => {});
    }
    return { url: 'ok', source: 'netease' };
  };
  const inflight = f.ensureNativeQueue('pb-progress');
  await waiting;
  await f.deps['./playGen'].bumpPlayGen();
  f.state.queue = [song(3)];
  await f.ensureNativeQueue('play-start');
  await inflight;
  assert.deepEqual(f.state.queue.map((track) => Number(track.id)), [3, 4]);
});

test('系统媒体库和手选文件夹的歌曲息屏续播不需要在线请求', async () => {
  const f = fixture();
  f.attachQueueUI();
  f.snap.playList = [song(1), { ...song('local-2'), localUri: 'file:///Music/a.mp3' },
    { ...song('local-folder-xyz'), localUri: 'content://provider/document/test' }];
  await f.ensureNativeQueue('play-start');
  assert.deepEqual(f.state.queue.slice(1).map((t) => t.url), ['file:///Music/a.mp3', 'content://provider/document/test']);
  assert.deepEqual(f.calls, []);
  f.state.status = 'ended';
  await f.ensureNativeQueue('pb-ended');
  assert.deepEqual(f.state.skips, [1]);
});

test('纯后台连续补队跨越六首预载窗口，顺序末尾保持停止', async () => {
  const f = fixture([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  for (let i = 0; i < 9; i++) {
    f.state.index = i;
    await f.ensureNativeQueue('pb-active');
    assert.equal(f.state.queue.length, Math.min(9, i + 7));
    assert.equal(Number(f.state.queue[i].id), i + 1);
  }
  f.state.status = 'ended';
  await f.ensureNativeQueue('pb-ended');
  assert.equal(f.state.plays, 0);
});

test('暂停、停止、缓冲时不会抢播', async () => {
  for (const status of ['paused', 'stopped', 'buffering']) {
    const f = fixture();
    f.state.status = status;
    await f.ensureNativeQueue('pb-ended');
    assert.equal(f.state.plays, 0);
    assert.deepEqual(f.state.skips, []);
  }
});

test('随机模式历史有重复 ID 时按原生活动索引续播', async () => {
  const f = fixture([1, 2, 3], 2);
  f.state.queue = [1, 2, 1, 3].map(song);
  f.state.index = 2;
  f.state.status = 'ended';
  await f.ensureNativeQueue('pb-ended');
  assert.deepEqual(f.state.skips, [3]);
});

test('跳过无音源曲目后，前台轮询不得反复删掉已就绪的队尾', async () => {
  const f = fixture();
  f.attachQueueUI();
  let requests = 0;
  f.parser.resolvePlayback = async (item) => {
    requests++;
    return item.id === 2 ? null : { url: 'ok', source: 'netease' };
  };
  await f.ensureNativeQueue('play-start');
  await f.ensureNativeQueue('progress');
  assert.equal(requests, 3);
  assert.deepEqual(f.state.queue.map((track) => Number(track.id)), [1, 3, 4]);
  f.snap.playList.splice(1, 0, song(9));
  await f.ensureNativeQueue('progress');
  assert.equal(Number(f.state.queue[1].id), 9);
});

test('单曲循环设置原生循环，不预载其他歌', async () => {
  const f = fixture([1, 2], 1);
  await f.ensureNativeQueue('pb-active');
  assert.equal(f.state.repeat, 1);
  assert.equal(f.state.queue.length, 1);
});

test('解析中切换播放代次，旧结果不能进入新队列', async () => {
  const f = fixture();
  f.parser.resolvePlayback = async () => {
    await f.deps['./playGen'].bumpPlayGen();
    return { url: 'old', source: 'netease' };
  };
  await f.ensureNativeQueue('pb-active');
  assert.equal(f.state.queue.length, 1);
});

test('共享运行时使用当前歌单并刷新快照，脱离界面后从快照继续', async () => {
  const f = fixture();
  const detach = f.attachQueueUI();
  f.snap.playList = [1, 9, 8, 7, 6].map(song);
  await f.ensureNativeQueue('play-start');
  assert.deepEqual(f.state.queue.map((t) => Number(t.id)), [1, 9, 8, 7, 6]);
  detach();
  f.state.index = 1;
  await f.ensureNativeQueue('pb-active');
  assert.equal(f.state.queue.at(-1).id, '6');
});

test('自动在线网易云优先，其次波点，音源随原生队列传递', async () => {
  const f = fixture([1, 2]);
  const get = f.api.get;
  f.api.get = async (...args) => {
    const result = await get(...args);
    if (args[0] === '/song/url/v1') result.data.data[0].url = null;
    return result;
  };
  await f.ensureNativeQueue('pb-active');
  assert.deepEqual(f.calls, ['netease', 'bodian']);
  assert.equal(f.state.queue[1].rnSource, 'bodian');
});

test('重启后按歌曲保留音源，优先于旧缓存和下载，恢复自动仅影响本曲', async () => {
  const f = fixture();
  await f.prefs.setConfig(2, ['bodian']);
  await f.prefs.setConfig(3, ['qq']);
  await f.parser.cache(2, { url: 'old', source: 'netease' }, 'higher');
  f.deps['./SongSourceConfigManager'] = load('services/SongSourceConfigManager', f.deps);
  const { musicParser } = load('services/musicParserService', f.deps);
  const resolve = (id) => musicParser.resolvePlayback(song(id), 'higher', true, 'file:///local');
  assert.equal((await resolve(2)).source, 'bodian');
  assert.equal((await resolve(1)).source, 'local');
  await f.prefs.clearConfig(2);
  assert.equal((await resolve(2)).source, 'local');
  assert.equal((await resolve(3)).source, 'qq');
});

test('不同音质或过期的缓存不复用，本地扫描文件不请求网络', async () => {
  const f = fixture();
  await f.parser.cache(1, { url: 'old', source: 'netease' }, 'lossless');
  await f.parser.resolvePlayback(song(1), 'higher', true);
  const key = 'music_url_cache_1';
  f.db.set(key, JSON.stringify({ ...JSON.parse(f.db.get(key)), expiresAt: 1 }));
  await f.parser.resolvePlayback(song(1), 'higher', true);
  await f.parser.resolvePlayback({ ...song(3), localUri: 'file:///music' }, 'higher', true);
  assert.deepEqual(f.calls, ['netease', 'netease']);
});
