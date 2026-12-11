import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import Module from 'module';

describe('quality_gate.yml mobile config-plugins shim', () => {
  it('defines iOS no-op shims and loads every local Expo plugin in konn3ct-mobile/app.config.js', () => {
    const repoRoot = path.resolve(__dirname, '../..');
    const qualityGateYml = fs.readFileSync(
      path.join(repoRoot, '.github/workflows/quality_gate.yml'),
      'utf8'
    );

    expect(qualityGateYml).toContain('withInfoPlist');
    expect(qualityGateYml).toContain('withXcodeProject');
    expect(qualityGateYml).toContain('withEntitlementsPlist');
    expect(qualityGateYml).toContain('withPodfile');
    expect(qualityGateYml).toContain('new Proxy(configPluginsBase');
    expect(qualityGateYml).toContain('writeStub("@expo/config-plugins/index.js", "@expo/config-plugins")');

    const mobileRoot = path.join(repoRoot, 'konn3ct-mobile');
    const modQueue = {
      android: {
        manifest: [] as any[],
        projectBuildGradle: [] as any[],
        appBuildGradle: [] as any[],
        mainActivity: [] as any[],
        mainApplication: [] as any[],
        dangerous: [] as any[],
      },
    };

    const configPluginsBase: Record<string, any> = {
      withAndroidManifest: (cfg: any, action: any) => { modQueue.android.manifest.push(action); return cfg; },
      withProjectBuildGradle: (cfg: any, action: any) => { modQueue.android.projectBuildGradle.push(action); return cfg; },
      withAppBuildGradle: (cfg: any, action: any) => { modQueue.android.appBuildGradle.push(action); return cfg; },
      withMainActivity: (cfg: any, action: any) => { modQueue.android.mainActivity.push(action); return cfg; },
      withMainApplication: (cfg: any, action: any) => { modQueue.android.mainApplication.push(action); return cfg; },
      withDangerousMod: (cfg: any, [platform, action]: [string, any]) => {
        if (platform === 'android') modQueue.android.dangerous.push(action);
        return cfg;
      },
      withInfoPlist: (cfg: any) => cfg,
      withXcodeProject: (cfg: any) => cfg,
      withEntitlementsPlist: (cfg: any) => cfg,
      withAppDelegate: (cfg: any) => cfg,
      withPodfile: (cfg: any) => cfg,
      withPodfileProperties: (cfg: any) => cfg,
    };

    const configPluginsShim = new Proxy(configPluginsBase, {
      get(target, prop) {
        if (prop in target) return target[prop as string];
        if (typeof prop === 'string' && prop.startsWith('with')) return (cfg: any) => cfg;
        return undefined;
      },
    });

    const origLoad = (Module as any)._load;
    (Module as any)._load = function (request: string, parent: any, isMain: boolean) {
      if (request === '@expo/config-plugins') return configPluginsShim;
      return origLoad.apply(this, [request, parent, isMain]);
    };

    try {
      const appConfig = require(path.join(mobileRoot, 'app.config.js'));
      let cfg = appConfig.expo;
      const loadedPlugins: string[] = [];

      for (const pluginEntry of cfg.plugins || []) {
        const pluginPath = Array.isArray(pluginEntry) ? pluginEntry[0] : pluginEntry;
        if (typeof pluginPath === 'string' && pluginPath.startsWith('./plugins/')) {
          const resolved = require.resolve(path.join(mobileRoot, pluginPath));
          delete require.cache[resolved];
          const pluginFn = require(resolved);
          cfg = pluginFn(cfg);
          loadedPlugins.push(pluginPath);
        }
      }

      expect(loadedPlugins).toContain('./plugins/withIosSceneDelegate');
      expect(loadedPlugins.length).toBeGreaterThan(0);
    } finally {
      (Module as any)._load = origLoad;
    }
  });
});
