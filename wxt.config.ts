import { defineConfig } from 'wxt';
import { version } from './package.json';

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
    // 解压包同路径覆盖后，Chromium 冷启动可能继续运行缓存的同名旧后台。
    'entrypoints:resolved': (wxt, entries) => {
      if (wxt.config.command !== 'build') return;
      const background = entries.find(entry => entry.type === 'background');
      if (background) background.name = `background-${version}`;
    },
    // 回退测试仍会编译旧界面。只保留其路径类型，不向 2.0 产物复制这些文件。
    'prepare:publicPaths': (_, paths) => {
      paths.push('manager.html', 'sidepanel.html', 'siftmark-windows-mcp.zip');
    },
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
    permissions: ['bookmarks', 'tabs', 'storage', 'favicon', 'scripting', 'alarms', 'activeTab', 'contextMenus'],
    // 只公开空的提示外壳。真实书签和用途必须通过后台校验本次操作后读取。
    web_accessible_resources: [{ resources: ['save.html'], matches: ['http://*/*', 'https://*/*'] }],
    optional_permissions: ['history'],
    optional_host_permissions: ['http://*/*', 'https://*/*'],
    action: { default_title: 'Siftmark', default_icon: extensionIcons },
    commands: {
      _execute_action: { suggested_key: { default: 'Ctrl+Shift+K', mac: 'Command+Shift+K' } },
      'save-current-page': {
        suggested_key: { default: 'Ctrl+Shift+S', mac: 'Command+Shift+S' },
        description: '收藏当前网页'
      }
    },
    incognito: 'not_allowed'
  }
});
