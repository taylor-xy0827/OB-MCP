import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const root = 'sandbox/para';
await mkdir(root, { recursive: true });
for (const dir of ['00-Inbox', '01-Projects', '02-Areas/自我记录', '04-Archives', '_Templates', '_Canvas', '_Excalidraw', '03-Resources']) {
  await mkdir(join(root, dir), { recursive: true });
}

const samples = {
  'AGENTS.md': '# 模拟 PARA 规则\n\n活动项目在 01-Projects。日志按日期分节，标题使用 ## YYYY-MM-DD。目标不明确时先询问。\n',
  '02-Areas/自我记录/自我记录.md': '# 自我记录\n\n## 2026-12-24\n- 散步时听到风声。\n\n## 2026-12-25\n- 路上看见一盏蓝灯。\n\n## 2026-12-26\n- 读完一本书。\n',
  '02-Areas/自我记录/散步.md': '---\ntags: [散步, 日常]\n---\n# 散步\n\n## 2026-12-25\n- 沿河走了一圈。 #观察 ^river\n',
  '01-Projects/示例项目.md': '# 示例项目\n\n## 2026-12-25\n确认本地验证范围。\n',
  '04-Archives/散步.md': '# 旧记录\n\n## 2025-12-25\n- 旧的散步记录。\n',
  '03-Resources/排除样本.md': '仅用于测试的占位文本 TEST_EXCLUDED_ONLY\n',
};
for (const [name, body] of Object.entries(samples)) {
  try {
    await writeFile(join(root, name), body, { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}
