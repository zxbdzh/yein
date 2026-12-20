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
    // WXT 默认绑定 popup.html 会吃掉工具栏点击和 _execute_action，改由后台按页分流。
    'build:manifestGenerated': (_, manifest) => {
      if (manifest.action) delete manifest.action.default_popup;
    },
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
    // 只公开待验证的两个空壳，不开放原生 popup 和设置页。
    web_accessible_resources: [{ resources: ['save.html', 'launcher.html'], matches: ['http://*/*', 'https://*/*'] }],
    optional_permissions: ['history'],
    optional_host_permissions: ['http://*/*', 'https://*/*'],
    action: { default_title: '页引 · PageCue 搜索', default_icon: extensionIcons },
    commands: {
      'open-search': {
        suggested_key: { default: 'Ctrl+Shift+K', mac: 'Command+Shift+K' },
        description: '唤起搜索'
      },
      'save-current-page': {
        suggested_key: { default: 'Ctrl+Shift+S', mac: 'Command+Shift+S' },
        description: '收藏当前网页'
      }
    },
    incognito: 'not_allowed'
  }
});
