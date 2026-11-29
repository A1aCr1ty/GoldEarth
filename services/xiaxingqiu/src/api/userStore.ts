/**
 * 按当前登录用户分桶的 localStorage 读写。
 *
 * 分桶的是「用户产生的内容/行为记录」——草稿、搜索历史、最近@的人、最近表情：
 * 同一浏览器换账号登录时，不该看到上一个账号的未发送草稿和搜索记录。
 * 主题、布局、广场刷新间隔这类**设备/显示偏好**故意不分桶（登录页要用、与账号无关），
 * 仍直接用 localStorage。
 *
 * 键名 = 基础键 + '::' + 用户 id（基础键沿用 App 使用的原始键名）。
 * 旧数据（分桶前没有后缀的键）在**首次读取**时迁入当前用户桶：复制到带后缀键后删除旧键。
 * 必须删旧键：一是共用浏览器时旧共享数据只能归先读者，之后彻底隔离；二是不清除的话，
 * 删除类操作（发帖后清草稿、清搜索历史）会因回落读到旧键而让已删内容「复活」。
 *
 * 时机：AuthProvider 在 /auth/status 返回后（ready 置位前）同步调用 setUserScope，
 * 而 App 对未就绪状态有整页门控（App.tsx 的 ready 分支），子组件的本地存储读写
 * 只会发生在桶已定好之后。
 */
let currentUid: string | null = null;

export function setUserScope(uid: string | null): void {
  currentUid = uid || null;
}

function scopedKeyOf(key: string): string {
  return currentUid ? `${key}::${currentUid}` : key;
}

export function localGet(key: string): string | null {
  try {
    if (!currentUid) return localStorage.getItem(key);
    const scopedKey = `${key}::${currentUid}`;
    const scoped = localStorage.getItem(scopedKey);
    if (scoped !== null) return scoped;
    const legacy = localStorage.getItem(key);
    if (legacy === null) return null;
    try {
      localStorage.setItem(scopedKey, legacy); // 复制成功才删旧键
      localStorage.removeItem(key);
    } catch { /* 迁移失败不致命：本次照常返回旧值，下次读再迁 */ }
    return legacy;
  } catch {
    return null;
  }
}

export function localSet(key: string, value: string): void {
  try {
    localStorage.setItem(scopedKeyOf(key), value);
  } catch {
    /* 配额满 / 隐私模式：持久化失败不影响本次使用 */
  }
}

export function localRemove(key: string): void {
  try {
    localStorage.removeItem(scopedKeyOf(key));
  } catch {
    /* 忽略 */
  }
}
