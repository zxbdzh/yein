export const pageAccess = { origins: ['http://*/*', 'https://*/*'] };

// 两种协议可以分别撤销，只处理实际剩下的通配项，不把单独的模型站点算进去。
export async function grantedPageOrigins() {
  const { origins = [] } = await chrome.permissions.getAll();
  return pageAccess.origins.filter(origin => origins.includes(origin));
}

export async function releasePageAccess() {
  const origins = await grantedPageOrigins();
  if (origins.length) await chrome.permissions.remove({ origins });
}
