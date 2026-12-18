import { defineConfig } from 'wxt';

const extensionIcons = {
  16: 'icons/siftmark-16.png',
  32: 'icons/siftmark-32.png',
  48: 'icons/siftmark-48.png',
  128: 'icons/siftmark-128.png'
};

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  entrypointsDir: 'v2/entrypoints',
  hooks: {
    // 旧版打包可能在 public 中留下更新器和本机客户端，白名单阻止它们进入 2.0。
    'build:publicAssets': (_, files) => {
      const required = new Set([...Object.values(extensionIcons), '_locales/zh_CN/messages.json']);
      const assets = files.filter(file => required.delete(file.relativeDest.replaceAll('\\', '/')));
      if (required.size) throw new Error('扩展缺少资源 ' + [...required].join(', '));
      files.splice(0, files.length, ...assets);
    }
  },
  vite: () => ({
    build: {
      // Chrome treats extension-page module preloads as a different execution world.
      modulePreload: false
    }
  }),
  manifest: {
    name: '__MSG_extensionName__',
    description: '__MSG_extensionDescription__',
    default_locale: 'zh_CN',
    icons: extensionIcons,
    // VisitItem.isLocal 从 Chrome 115 才能区分本机与跨设备访问。
    minimum_chrome_version: '115',
    permissions: ['bookmarks', 'tabs', 'storage', 'favicon', 'scripting', 'alarms'],
    optional_permissions: ['history'],
    optional_host_permissions: ['http://*/*', 'https://*/*'],
    action: { default_title: 'Siftmark', default_icon: extensionIcons },
    commands: {
      _execute_action: { suggested_key: { default: 'Ctrl+Shift+K', mac: 'Command+Shift+K' } }
    },
    incognito: 'not_allowed'
  }
});
