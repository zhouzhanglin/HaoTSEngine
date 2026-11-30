/**
 * JS 包的加解密工具（构建与冒烟测试共用）。
 *
 * 密钥的**唯一真源**是 `unity6-bridge/Assets/HaoTS/Scripts/HaoTSBundleKey.cs` 里的
 * 4 段十六进制分片 + 异或掩码；这里解析出同一把钥匙，保证「构建加密」与「运行时解密」不会漂移。
 * 换密钥只需改那个 C# 文件。
 *
 * 包格式（与 C# 的 HaoTSBundle.Load 对齐）：
 *   [16 字节 IV][AES-128-CBC 密文][32 字节 HMAC-SHA256]（HMAC 覆盖 IV + 密文）
 *
 * 不用 AES-GCM 是因为 IL2CPP 在部分平台不支持 AesGcm；AES-CBC + HMAC 是通用的。
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { root } from './unity-projects.mjs';

/**
 * 密钥文件候选：仓库里有两个工程；客户端的内置框架里只有 `unity-templates/<variant>`。
 * 取第一个存在的，保证「构建加密」与导出工程里的 C# 用的是同一份源文件。
 */
const KEY_FILES = [
  path.join(root, 'unity6-bridge/Assets/HaoTS/Scripts/HaoTSBundleKey.cs'),
  path.join(root, 'unity-templates/unity6/Assets/HaoTS/Scripts/HaoTSBundleKey.cs'),
  path.join(root, 'unity-templates/unity2022/Assets/HaoTS/Scripts/HaoTSBundleKey.cs'),
  path.join(root, 'unity2022-bridge/Assets/HaoTS/Scripts/HaoTSBundleKey.cs'),
];
const KEY_FILE = KEY_FILES.find((file) => existsSync(file)) ?? KEY_FILES[0];

const IV_SIZE = 16;
const MAC_SIZE = 32;

/** 从 C# 源文件解析出 32 字节密钥 */
export async function loadBundleKey() {
  const source = await readFile(KEY_FILE, 'utf8');

  const parts = [...source.matchAll(/Part[1-4]\s*=\s*"([0-9a-fA-F]+)"/g)].map((match) => match[1]);
  const maskText = source.match(/Mask\s*=\s*"([0-9a-fA-F]+)"/)?.[1];

  if (parts.length !== 4 || !maskText) {
    throw new Error(
      `无法从 ${path.relative(root, KEY_FILE)} 解析密钥：需要 Part1..Part4 与 Mask 五个十六进制常量`,
    );
  }

  const mask = Number.parseInt(maskText, 16);
  const key = Buffer.from(parts.join(''), 'hex').map((byte) => byte ^ mask);

  if (key.length !== 32) {
    throw new Error(`密钥长度应为 32 字节（16 AES + 16 HMAC），实际 ${key.length} 字节`);
  }

  return key;
}

/** 明文 → 加密缓冲（IV + 密文 + tag） */
export async function encryptBundle(plain) {
  const key = await loadBundleKey();
  const iv = randomBytes(IV_SIZE);

  const cipher = createCipheriv('aes-128-cbc', key.subarray(0, 16), iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);

  const mac = createHmac('sha256', key.subarray(16, 32))
    .update(iv)
    .update(body)
    .digest();

  return Buffer.concat([iv, body, mac]);
}

/** 加密缓冲 → 明文（冒烟测试用；Unity 侧对应 HaoTSBundle.Load） */
export async function decryptBundle(raw) {
  if (raw.length <= IV_SIZE + MAC_SIZE) throw new Error('加密包长度不足');

  const key = await loadBundleKey();
  const iv = raw.subarray(0, IV_SIZE);
  const body = raw.subarray(IV_SIZE, raw.length - MAC_SIZE);
  const tag = raw.subarray(raw.length - MAC_SIZE);

  const expected = createHmac('sha256', key.subarray(16, 32))
    .update(iv)
    .update(body)
    .digest();

  if (tag.length !== expected.length || !timingSafeEqual(tag, expected)) {
    throw new Error('加密包校验失败（密钥不匹配或文件被改动）');
  }

  const decipher = createDecipheriv('aes-128-cbc', key.subarray(0, 16), iv);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}
