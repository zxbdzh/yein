export const pageAccess = { origins: ['http://*/*', 'https://*/*'] };

// 简述需要同时读取两种协议。只释放广域授权，不撤销单独授权的模型地址。
export async function releasePageAccess() {
  if (await chrome.permissions.contains(pageAccess)) {
    await chrome.permissions.remove(pageAccess);
  }
}
