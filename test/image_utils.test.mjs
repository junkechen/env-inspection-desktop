import assert from 'node:assert';

// api.js 依赖浏览器全局对象，先提供最小 mock，再动态导入模块
global.window = { __API_BASE__: 'https://mock-gw.example.com/api', localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } };
global.location = { hash: '' };

const { api } = await import('../app/js/api.js');
const { resolveImageUrl, resolveIssuePhotos, resolveIssuesPhotos } = await import('../app/js/image_utils.js');

// 模拟 api.getFileUrl：把 cloud:// 前缀替换为 https://fake/，其他返回原值
const calls = [];
api.getFileUrl = async (filePath, maxAge) => {
  calls.push({ filePath, maxAge });
  return filePath.replace('cloud://', 'https://fake.cdn/');
};

console.log('image_utils 测试：');

// 1. http 链接原样返回
assert.strictEqual(await resolveImageUrl('https://example.com/a.jpg'), 'https://example.com/a.jpg');
console.log('  ✓ http(s) 链接原样返回');

// 2. cloud:// 被刷新为临时 URL
assert.strictEqual(await resolveImageUrl('cloud://env.bucket/hazards/1.jpg'), 'https://fake.cdn/env.bucket/hazards/1.jpg');
console.log('  ✓ cloud:// fileID 被刷新为临时 URL');

// 3. 缓存生效：同一 fileID 只请求一次
await resolveImageUrl('cloud://env.bucket/hazards/1.jpg');
assert.strictEqual(calls.filter(c => c.filePath === 'cloud://env.bucket/hazards/1.jpg').length, 1);
console.log('  ✓ 同一 fileID 仅请求一次云函数');

// 4. resolveIssuePhotos 刷新对象内所有照片
const issue = {
  photos: ['cloud://a/1.jpg', 'https://b/2.jpg'],
  rectificationPhotos: ['cloud://a/3.jpg'],
  rectificationHistory: [
    { photos: ['cloud://a/4.jpg'] },
    { photos: ['https://b/5.jpg'] }
  ]
};
await resolveIssuePhotos(issue);
assert.deepStrictEqual(issue.photos, ['https://fake.cdn/a/1.jpg', 'https://b/2.jpg']);
assert.deepStrictEqual(issue.rectificationPhotos, ['https://fake.cdn/a/3.jpg']);
assert.deepStrictEqual(issue.rectificationHistory[0].photos, ['https://fake.cdn/a/4.jpg']);
assert.deepStrictEqual(issue.rectificationHistory[1].photos, ['https://b/5.jpg']);
console.log('  ✓ resolveIssuePhotos 递归刷新所有照片字段');

// 5. resolveIssuesPhotos 批量处理多个 issue
const list = [
  { photos: ['cloud://a/x.jpg'] },
  { rectificationPhotos: ['cloud://a/y.jpg'] }
];
await resolveIssuesPhotos(list);
assert.deepStrictEqual(list[0].photos, ['https://fake.cdn/a/x.jpg']);
assert.deepStrictEqual(list[1].rectificationPhotos, ['https://fake.cdn/a/y.jpg']);
console.log('  ✓ resolveIssuesPhotos 批量处理 issue 列表');

// 6. v1.0.58 Electron 环境：resolveImageForDisplay 经主进程代理为 data URL（绕开 Win10 证书限制）
const { resolveImageForDisplay, createImageResolver } = await import('../app/js/image_utils.js');
const fetched = [];
global.window.electronAPI = {
  fetchImageUrl: async (u) => { fetched.push(u); return { dataUrl: 'data:image/jpeg;base64,AAA' }; }
};
const disp = await resolveImageForDisplay('cloud://env.bucket/hazards/9.jpg');
assert.strictEqual(disp, 'data:image/jpeg;base64,AAA');
assert.strictEqual(fetched[0], 'https://fake.cdn/env.bucket/hazards/9.jpg');
console.log('  ✓ Electron 下经主进程代理为 data URL');

// 7. 主进程代理失败时回退直连 https（不返回空串）
global.window.electronAPI = { fetchImageUrl: async () => ({ error: 'timeout' }) };
const disp2 = await resolveImageForDisplay('cloud://env.bucket/hazards/10.jpg');
assert.strictEqual(disp2, 'https://fake.cdn/env.bucket/hazards/10.jpg');
console.log('  ✓ 代理失败回退直连 https');

// 8. createImageResolver：未解析时原样，ensureResolved 后 imgSrc 返回可显示地址（含 https 入参）
global.window.electronAPI = { fetchImageUrl: async () => ({ dataUrl: 'data:image/jpeg;base64,BBB' }) };
const { imgSrc, ensureResolved } = createImageResolver();
const rawCloud = 'cloud://env.bucket/hazards/11.jpg';
assert.strictEqual(imgSrc(rawCloud), rawCloud);
await ensureResolved([rawCloud, 'https://example.com/plain.jpg']);
assert.strictEqual(imgSrc(rawCloud), 'data:image/jpeg;base64,BBB');
assert.strictEqual(imgSrc('https://example.com/plain.jpg'), 'data:image/jpeg;base64,BBB');
assert.strictEqual(imgSrc(''), '');
console.log('  ✓ createImageResolver 映射表（cloud:// 与 https 均可解析）');

console.log('\n结果：8 通过 / 0 失败');
