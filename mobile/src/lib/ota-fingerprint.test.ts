/**
 * 原生指纹（热更新 runtimeVersion）单测。
 *
 * 这份指纹决定「设备要不要加载一个热更新包」，判错的两个方向都贵：
 *  - 该变不变：原生改了还把旧 JS 推给设备 → 启动即崩；
 *  - 不该变却变：纯 JS 改动后所有设备都收不到热更新，等于白做。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  computeNativeFingerprint,
  normalizeGradle,
  normalizeGradleWrapper,
  normalizeLineEndings,
} from '../../scripts/ota-fingerprint.mjs';

let mobile: string;

function put(rel: string, content: string | Buffer) {
  const full = join(mobile, ...rel.split('/'));
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, content);
}

/** 一份最小但完整的 mobile/ 目录：android 工程 + react-native + 一个原生依赖 + 一个纯 JS 依赖 */
function scaffold() {
  put(
    'android/app/build.gradle',
    'android {\n  defaultConfig {\n    versionCode 74\n    versionName "2.5.54"\n  }\n}\n'
  );
  put('android/app/src/main/AndroidManifest.xml', '<manifest package="com.dustnote" />\n');
  put(
    'android/gradle/wrapper/gradle-wrapper.properties',
    'distributionUrl=https://mirrors.example.com/gradle-8.4-all.zip\n'
  );
  put(
    'package.json',
    JSON.stringify({
      name: 'mobile',
      dependencies: { 'react-native': '0.74.1', 'rn-foo': '1.0.0', 'js-only': '2.0.0' },
    })
  );
  put(
    'node_modules/react-native/package.json',
    JSON.stringify({ name: 'react-native', version: '0.74.1' })
  );
  put('node_modules/rn-foo/package.json', JSON.stringify({ name: 'rn-foo', version: '1.0.0' }));
  mkdirSync(join(mobile, 'node_modules/rn-foo/android'), { recursive: true });
  put('node_modules/js-only/package.json', JSON.stringify({ name: 'js-only', version: '2.0.0' }));
  put('react-native.config.js', 'module.exports = {};\n');
  put('src/App.tsx', 'export default function App() { return null; }\n');
}

const fp = () => computeNativeFingerprint(mobile).fingerprint;

beforeEach(() => {
  mobile = mkdtempSync(join(tmpdir(), 'ota-fp-'));
  scaffold();
});

afterEach(() => rmSync(mobile, { recursive: true, force: true }));

describe('归一化', () => {
  it('CRLF → LF', () => {
    expect(normalizeLineEndings(Buffer.from('a\r\nb\r\n\r\nc')).toString()).toBe('a\nb\n\nc');
    expect(normalizeLineEndings(Buffer.from('a\nb')).toString()).toBe('a\nb');
    // 孤立的 \r 不动
    expect(normalizeLineEndings(Buffer.from('a\rb')).toString()).toBe('a\rb');
  });

  it('版本号 bump 不算原生变动', () => {
    expect(normalizeGradle('versionCode 74\nversionName "2.5.54"')).toBe(
      'versionCode <n>\nversionName "<v>"'
    );
  });

  it('gradle 发行包地址只保留版本号', () => {
    const mirror = normalizeGradleWrapper(
      'distributionUrl=https://m.aliyun.com/gradle-8.4-all.zip'
    );
    const official = normalizeGradleWrapper(
      'distributionUrl=https://services.gradle.org/distributions/gradle-8.4-all.zip'
    );
    expect(mirror).toBe(official);
    expect(mirror).toContain('gradle-8.4');
    expect(
      normalizeGradleWrapper(
        'distributionUrl=https://services.gradle.org/distributions/gradle-8.9-all.zip'
      )
    ).not.toBe(mirror);
  });
});

describe('指纹稳定性', () => {
  it('两次计算结果一致', () => {
    expect(fp()).toMatch(/^[a-f0-9]{16}$/);
    expect(fp()).toBe(fp());
  });

  it('纯 JS 改动（src/、纯 JS 依赖版本）不改变指纹', () => {
    const before = fp();
    put('src/App.tsx', 'export default function App() { return 1; }\n');
    put('node_modules/js-only/package.json', JSON.stringify({ name: 'js-only', version: '3.0.0' }));
    expect(fp()).toBe(before);
  });

  it('只 bump versionCode / versionName 不改变指纹（旧 APK 仍能吃新 JS 包）', () => {
    const before = fp();
    put(
      'android/app/build.gradle',
      'android {\n  defaultConfig {\n    versionCode 75\n    versionName "2.5.55"\n  }\n}\n'
    );
    expect(fp()).toBe(before);
  });

  it('CI 把 gradle 下载地址换成官方源，不改变指纹', () => {
    const before = fp();
    put(
      'android/gradle/wrapper/gradle-wrapper.properties',
      'distributionUrl=https://services.gradle.org/distributions/gradle-8.4-all.zip\n'
    );
    expect(fp()).toBe(before);
  });

  it('工作区换行符 CRLF / LF 不改变指纹（Windows 与 CI 同值）', () => {
    const before = fp();
    put(
      'android/app/build.gradle',
      'android {\r\n  defaultConfig {\r\n    versionCode 74\r\n    versionName "2.5.54"\r\n  }\r\n}\r\n'
    );
    put('android/app/src/main/AndroidManifest.xml', '<manifest package="com.dustnote" />\r\n');
    expect(fp()).toBe(before);
  });

  it('只存在于某台机器的文件不进入指纹：隐藏文件、build/、keystore、local.properties', () => {
    const before = fp();
    put('android/.keystore-base64.txt', 'secret');
    put('android/.mimosa/hook-state/sess_abc.json', '{"n":1}');
    put('android/app/build/generated/rncli/PackageList.java', 'class PackageList {}');
    put('android/app/release.keystore', Buffer.from([0, 1, 2]));
    put('android/local.properties', 'sdk.dir=D\\\\DevEnv\\\\android\\\\Sdk');
    put('android/keystore.properties', 'storePassword=x');
    expect(fp()).toBe(before);
  });

  it('测试代码不进入指纹：改一行单测不算一个新的原生版本', () => {
    const before = fp();
    put('android/app/src/test/java/com/dustnote/HotUpdateCoreTest.kt', 'class A\n');
    put('android/app/src/androidTest/java/com/dustnote/SmokeTest.kt', 'class B\n');
    expect(fp()).toBe(before);
    // 同名目录不在 src/test 下时照常计入
    put('android/app/src/main/res/test/values.xml', '<resources />\n');
    expect(fp()).not.toBe(before);
  });
});

describe('该变的时候必须变', () => {
  it('改 Kotlin / Manifest', () => {
    const before = fp();
    put('android/app/src/main/java/com/dustnote/MainApplication.kt', 'class MainApplication\n');
    expect(fp()).not.toBe(before);
  });

  it('升级 react-native', () => {
    const before = fp();
    put(
      'node_modules/react-native/package.json',
      JSON.stringify({ name: 'react-native', version: '0.75.0' })
    );
    expect(fp()).not.toBe(before);
  });

  it('升级带原生代码的依赖', () => {
    const before = fp();
    put('node_modules/rn-foo/package.json', JSON.stringify({ name: 'rn-foo', version: '1.1.0' }));
    expect(fp()).not.toBe(before);
  });

  it('新装一个带 android/ 目录的依赖', () => {
    const before = fp();
    put(
      'package.json',
      JSON.stringify({
        name: 'mobile',
        dependencies: {
          'react-native': '0.74.1',
          'rn-foo': '1.0.0',
          'js-only': '2.0.0',
          'rn-new': '0.1.0',
        },
      })
    );
    put('node_modules/rn-new/package.json', JSON.stringify({ name: 'rn-new', version: '0.1.0' }));
    mkdirSync(join(mobile, 'node_modules/rn-new/android'), { recursive: true });
    expect(fp()).not.toBe(before);
  });

  it('找不到 react-native 时明确报错，而不是算出一个残缺指纹', () => {
    rmSync(join(mobile, 'node_modules/react-native'), { recursive: true, force: true });
    expect(() => fp()).toThrow(/pnpm install/);
  });
});
